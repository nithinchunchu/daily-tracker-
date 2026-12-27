(() => {
  "use strict";

  // Zero-dependency browser XLSX & CSV reader (works 100% offline via DecompressionStream + DOMParser)

  function readU16(view, off) { return view.getUint16(off, true); }
  function readU32(view, off) { return view.getUint32(off, true); }

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("This browser does not support built-in .xlsx unzipping — save as .csv or update your browser.");
    }
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const resp = new Response(ds.readable);
    const buf = await resp.arrayBuffer();
    return new Uint8Array(buf);
  }

  async function unzipXlsx(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const bytes = new Uint8Array(arrayBuffer);
    const td = new TextDecoder("utf-8");

    // Locate End of Central Directory (EOCD) signature 0x06054b50 from end
    let eocd = -1;
    const minPos = Math.max(0, bytes.length - 65558);
    for (let i = bytes.length - 22; i >= minPos; i--) {
      if (readU32(view, i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd === -1) throw new Error("Not a valid .xlsx file (ZIP directory not found).");

    const cdCount = readU16(view, eocd + 10);
    const cdOffset = readU32(view, eocd + 16);
    const entries = {};

    let pos = cdOffset;
    for (let i = 0; i < cdCount; i++) {
      if (readU32(view, pos) !== 0x02014b50) break;
      const method = readU16(view, pos + 10);
      const compSize = readU32(view, pos + 20);
      const nameLen = readU16(view, pos + 28);
      const extraLen = readU16(view, pos + 30);
      const commentLen = readU16(view, pos + 32);
      const localOff = readU32(view, pos + 42);
      const name = td.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
      pos += 46 + nameLen + extraLen + commentLen;

      if (name.endsWith("/")) continue;
      if (readU32(view, localOff) !== 0x04034b50) continue;
      const lNameLen = readU16(view, localOff + 26);
      const lExtraLen = readU16(view, localOff + 28);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      const rawData = bytes.subarray(dataStart, dataStart + compSize);

      entries[name] = { method, rawData };
    }

    async function readText(path) {
      const entry = entries[path];
      if (!entry) return null;
      let out;
      if (entry.method === 0) out = entry.rawData;
      else if (entry.method === 8) out = await inflateRaw(entry.rawData);
      else throw new Error(`Unsupported compression method (${entry.method}) in .xlsx`);
      return td.decode(out);
    }

    return { entries, readText };
  }

  function parseXml(xmlText) {
    return new DOMParser().parseFromString(xmlText, "application/xml");
  }

  function colToIdx(ref) {
    let idx = 0;
    for (let i = 0; i < ref.length; i++) {
      const code = ref.charCodeAt(i);
      if (code >= 65 && code <= 90) idx = idx * 26 + (code - 64);
      else if (code >= 97 && code <= 122) idx = idx * 26 + (code - 96);
      else break;
    }
    return idx - 1;
  }

  function getTextAll(el) {
    if (!el) return "";
    const ts = el.getElementsByTagName("t");
    let s = "";
    for (let i = 0; i < ts.length; i++) s += ts[i].textContent || "";
    return s;
  }

  function extractSheetRows(sheetXmlText, relsXmlText, sst) {
    const doc = parseXml(sheetXmlText);
    const rmap = {};
    if (relsXmlText) {
      const rdoc = parseXml(relsXmlText);
      const rels = rdoc.getElementsByTagName("Relationship");
      for (let i = 0; i < rels.length; i++) {
        rmap[rels[i].getAttribute("Id")] = rels[i].getAttribute("Target") || "";
      }
    }
    const hlinks = {};
    const hNodes = doc.getElementsByTagName("hyperlink");
    for (let i = 0; i < hNodes.length; i++) {
      const ref = hNodes[i].getAttribute("ref");
      const rid = hNodes[i].getAttribute("r:id") || hNodes[i].getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
      if (ref && rid && rmap[rid]) hlinks[ref] = rmap[rid];
    }

    const rowMap = {};
    const rowNodes = doc.getElementsByTagName("row");
    for (let i = 0; i < rowNodes.length; i++) {
      const rNum = Number(rowNodes[i].getAttribute("r"));
      if (!rNum) continue;
      const cells = rowNodes[i].getElementsByTagName("c");
      const cols = {};
      for (let j = 0; j < cells.length; j++) {
        const c = cells[j];
        const ref = c.getAttribute("r") || "";
        const col = colToIdx(ref);
        const t = c.getAttribute("t") || "";
        let val = "";
        if (t === "s") {
          const v = c.getElementsByTagName("v")[0];
          if (v && v.textContent !== "") val = sst[Number(v.textContent)] ?? "";
        } else if (t === "inlineStr") {
          val = getTextAll(c);
        } else {
          const v = c.getElementsByTagName("v")[0];
          val = v ? (v.textContent || "") : "";
        }
        cols[col] = { v: String(val).trim(), link: hlinks[ref] || "" };
      }
      rowMap[rNum] = cols;
    }
    return rowMap;
  }

  function cell(rows, r, c) {
    return (rows[r] && rows[r][c]) ? rows[r][c] : { v: "", link: "" };
  }

  function sortedRowNums(rows) {
    return Object.keys(rows).map(Number).sort((a, b) => a - b);
  }

  function normalizeTarget(target) {
    const clean = String(target || "").replace(/^\/+/, "");
    return clean.startsWith("xl/") ? clean : "xl/" + clean;
  }

  function findHeaderRow(rows, keywords) {
    for (const r of sortedRowNums(rows)) {
      const line = Object.values(rows[r]).map((x) => x.v.toLowerCase()).join(" | ");
      if (keywords.some((kw) => line.includes(kw))) return r;
    }
    return null;
  }

  function parsePlanSheet(rows) {
    const hRow = findHeaderRow(rows, ["tool / focus", "hands-on lab", "day"]);
    const startRow = hRow ? hRow + 1 : 2;
    const plan = [];
    for (const r of sortedRowNums(rows)) {
      if (r < startRow) continue;
      const dayRaw = cell(rows, r, 0).v;
      const dayNum = Number(dayRaw);
      const tool = cell(rows, r, 1).v;
      if (!dayRaw || Number.isNaN(dayNum) || dayNum <= 0 || !tool) continue;
      const c4 = cell(rows, r, 4);
      const c5 = cell(rows, r, 5);
      const c6 = cell(rows, r, 6);
      const toolSrc = c4.link || (c4.v.startsWith("http") ? c4.v : "");
      const taskUrl = c5.link || (c5.v.startsWith("http") ? c5.v : "");
      const ytUrl = c6.link || (c6.v.startsWith("http") ? c6.v : `https://www.youtube.com/results?search_query=${encodeURIComponent(tool + " tutorial")}`);
      plan.push({
        day: Math.round(dayNum),
        tool,
        lab: cell(rows, r, 2).v,
        task: cell(rows, r, 3).v,
        toolSource: toolSrc || "https://www.google.com/search?q=" + encodeURIComponent(tool + " documentation"),
        taskResource: c5.v,
        taskResourceUrl: taskUrl,
        youtubeLabel: c6.v || `Watch: ${tool}`,
        youtubeUrl: ytUrl,
        done: cell(rows, r, 7).v.toLowerCase() === "yes",
      });
    }
    return plan;
  }

  function parseTimetableSheet(rows) {
    const hRow = findHeaderRow(rows, ["activity", "time"]) || 1;
    const timetable = [];
    let total = "";
    let note = "";
    let id = 1;
    for (const r of sortedRowNums(rows)) {
      if (r <= hRow) continue;
      const c0 = cell(rows, r, 0).v;
      const c1 = cell(rows, r, 1).v;
      const c2 = cell(rows, r, 2).v;
      if (!c0 && !c1) continue;
      if (/^total$/i.test(c0)) { total = c1; continue; }
      if (!c1 && !c2) { note = c0; continue; }
      timetable.push({ id: id++, time: c0, activity: c1, duration: c2 });
    }
    return { timetable, timetableMeta: { total, note } };
  }

  function parseToolsSheet(rows, fallbackTools) {
    const hRow = findHeaderRow(rows, ["tool", "plan days"]) || 1;
    const tools = [];
    for (const r of sortedRowNums(rows)) {
      if (r <= hRow) continue;
      const noRaw = Number(cell(rows, r, 0).v);
      const tool = cell(rows, r, 1).v;
      if (!tool || Number.isNaN(noRaw) || noRaw <= 0) continue;
      const c3 = cell(rows, r, 3);
      const c4 = cell(rows, r, 4);
      const matchOld = (fallbackTools || []).find((t) => t.tool.toLowerCase() === tool.toLowerCase());
      tools.push({
        no: Math.round(noRaw),
        tool,
        planDays: cell(rows, r, 2).v,
        resourceUrl: c3.link || c3.v || matchOld?.resourceUrl || "",
        youtubeLabel: c4.v || matchOld?.youtubeLabel || `Watch: ${tool}`,
        youtubeUrl: c4.link || matchOld?.youtubeUrl || `https://www.youtube.com/results?search_query=${encodeURIComponent(tool + " tutorial")}`,
        pricingTier: cell(rows, r, 5).v || matchOld?.pricingTier || "Free",
        notes: cell(rows, r, 6).v || matchOld?.notes || "",
      });
    }
    return tools;
  }

  function parseShoppingSheet(rows) {
    const hRow = findHeaderRow(rows, ["vegetable", "shopping", "item"]) || 1;
    const shopping = [];
    const shoppingNotes = [];
    let curTrip = "Trip 1";
    let id = 1;
    for (const r of sortedRowNums(rows)) {
      if (r <= hRow) continue;
      const c0 = cell(rows, r, 0).v;
      const c1 = cell(rows, r, 1).v;
      const c2 = cell(rows, r, 2).v;
      const c3 = cell(rows, r, 3).v;
      const c4 = cell(rows, r, 4).v;
      if (!c0 && !c1) continue;
      if (c0 && !c1 && !c2) {
        shoppingNotes.push(c0);
        continue;
      }
      if (c0) curTrip = c0;
      if (c1) {
        shopping.push({
          id: id++,
          trip: curTrip,
          item: c1,
          qty: c2 || "As needed",
          useOn: c3,
          bought: c4.toLowerCase() === "yes",
        });
      }
    }
    return { shopping, shoppingNotes };
  }

  function parseCookingSheet(rows) {
    const hRow = findHeaderRow(rows, ["breakfast", "dinner", "curry"]) || 1;
    const cooking = [];
    const cookingNotes = [];
    for (const r of sortedRowNums(rows)) {
      if (r <= hRow) continue;
      const c0 = cell(rows, r, 0).v;
      const dNum = Number(c0);
      if (!c0) continue;
      if (Number.isNaN(dNum) || dNum <= 0) {
        cookingNotes.push(c0);
        continue;
      }
      cooking.push({
        day: Math.round(dNum),
        shopping: cell(rows, r, 1).v,
        breakfast: cell(rows, r, 2).v,
        lunch: cell(rows, r, 3).v,
        dinner: cell(rows, r, 4).v,
      });
    }
    return { cooking, cookingNotes };
  }

  function parseSuggestionsSheet(rows) {
    const hRow = findHeaderRow(rows, ["suggestion", "tip"]) || 1;
    const suggestions = [];
    for (const r of sortedRowNums(rows)) {
      if (r <= hRow) continue;
      const no = Number(cell(rows, r, 0).v);
      const text = cell(rows, r, 1).v;
      if (!text || Number.isNaN(no) || no <= 0) continue;
      suggestions.push({ no: Math.round(no), text });
    }
    return suggestions;
  }

  function parseCsvText(text) {
    const rows = [];
    let cur = [];
    let field = "";
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (ch === '"') inQuotes = false;
        else field += ch;
      } else {
        if (ch === '"') inQuotes = true;
        else if (ch === ",") { cur.push(field.trim()); field = ""; }
        else if (ch === "\n") { cur.push(field.trim()); rows.push(cur); cur = []; field = ""; }
        else if (ch !== "\r") field += ch;
      }
    }
    if (field.length || cur.length) { cur.push(field.trim()); rows.push(cur); }
    const rowMap = {};
    rows.forEach((arr, idx) => {
      if (arr.every((v) => !v)) return;
      const cols = {};
      arr.forEach((v, ci) => { cols[ci] = { v, link: "" }; });
      rowMap[idx + 1] = cols;
    });
    return rowMap;
  }

  async function parseExcelFile(file, baseData) {
    const lower = file.name.toLowerCase();
    const result = structuredClone(baseData);
    const updatedSheets = [];

    if (lower.endsWith(".csv")) {
      const txt = await file.text();
      const rowMap = parseCsvText(txt);
      const plan = parsePlanSheet(rowMap);
      if (!plan.length) throw new Error("No valid Day rows found in CSV. Use columns: Day, Tool, Hands-on lab, Task, Tool source, Task resource, YouTube, Done.");
      result.plan = plan;
      updatedSheets.push(`Plan (${plan.length} days)`);
      return { workbook: result, updatedSheets, fileName: file.name };
    }

    if (!lower.endsWith(".xlsx")) {
      throw new Error("Please select an .xlsx Excel file or a .csv plan file.");
    }

    const buf = await file.arrayBuffer();
    const zip = await unzipXlsx(buf);

    // Load shared strings table if present
    const sst = [];
    const sstXml = await zip.readText("xl/sharedStrings.xml");
    if (sstXml) {
      const doc = parseXml(sstXml);
      const sis = doc.getElementsByTagName("si");
      for (let i = 0; i < sis.length; i++) sst.push(getTextAll(sis[i]));
    }

    const wbXml = await zip.readText("xl/workbook.xml");
    const wbRelsXml = await zip.readText("xl/_rels/workbook.xml.rels");
    if (!wbXml || !wbRelsXml) throw new Error("Missing workbook metadata in .xlsx file.");

    const wbDoc = parseXml(wbXml);
    const relDoc = parseXml(wbRelsXml);
    const relMap = {};
    const rels = relDoc.getElementsByTagName("Relationship");
    for (let i = 0; i < rels.length; i++) {
      relMap[rels[i].getAttribute("Id")] = rels[i].getAttribute("Target") || "";
    }

    const sheets = wbDoc.getElementsByTagName("sheet");
    for (let i = 0; i < sheets.length; i++) {
      const name = sheets[i].getAttribute("name") || "";
      const lname = name.toLowerCase();
      const rid = sheets[i].getAttribute("r:id") || sheets[i].getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
      const target = normalizeTarget(relMap[rid]);
      const sheetXml = await zip.readText(target);
      if (!sheetXml) continue;
      const relsPath = target.replace("worksheets/", "worksheets/_rels/") + ".rels";
      const sheetRelsXml = await zip.readText(relsPath);
      const rows = extractSheetRows(sheetXml, sheetRelsXml, sst);

      if (lname.includes("plan") && !lname.includes("cook")) {
        const plan = parsePlanSheet(rows);
        if (plan.length) { result.plan = plan; updatedSheets.push(`Plan (${plan.length} days)`); }
      } else if (lname.includes("timetable") || lname.includes("routine")) {
        const { timetable, timetableMeta } = parseTimetableSheet(rows);
        if (timetable.length) {
          result.timetable = timetable;
          result.timetableMeta = timetableMeta;
          updatedSheets.push(`Timetable (${timetable.length} slots)`);
        }
      } else if (lname.includes("tool")) {
        const tools = parseToolsSheet(rows, baseData.tools);
        if (tools.length) { result.tools = tools; updatedSheets.push(`Tools (${tools.length})`); }
      } else if (lname.includes("shop") || lname.includes("veg")) {
        const { shopping, shoppingNotes } = parseShoppingSheet(rows);
        if (shopping.length) {
          result.shopping = shopping;
          result.shoppingNotes = shoppingNotes;
          updatedSheets.push(`Shopping (${shopping.length} items)`);
        }
      } else if (lname.includes("cook") || lname.includes("meal")) {
        const { cooking, cookingNotes } = parseCookingSheet(rows);
        if (cooking.length) {
          result.cooking = cooking;
          result.cookingNotes = cookingNotes;
          updatedSheets.push(`Cooking (${cooking.length} days)`);
        }
      } else if (lname.includes("suggest") || lname.includes("tip")) {
        const suggestions = parseSuggestionsSheet(rows);
        if (suggestions.length) {
          result.suggestions = suggestions;
          updatedSheets.push(`Suggestions (${suggestions.length})`);
        }
      }
    }

    if (!updatedSheets.length) {
      throw new Error("Could not match any sheets. Name tabs like: '30-day plan', 'Daily timetable', 'Tools list', 'Vegetable shopping', 'Cooking plan', 'Suggestions'.");
    }
    return { workbook: result, updatedSheets, fileName: file.name };
  }

  function buildTemplateCsv() {
    return [
      ["Day", "Tool / focus", "Hands-on lab", "Python, SQL or Git task", "Tool source (click)", "Python / SQL / Git resource", "YouTube (click)", "Done"],
      ["1", "Splunk", "Build a home SOC dashboard", "Python: alert summary script", "https://help.splunk.com/", "https://docs.python.org/3/tutorial/", "https://www.youtube.com/results?search_query=Splunk+dashboard+tutorial", "No"],
      ["2", "Wazuh", "Tune brute-force rules", "Git: push custom rule XML", "https://documentation.wazuh.com/current/", "https://git-scm.com/book/en/v2", "https://www.youtube.com/results?search_query=Wazuh+custom+rules", "No"],
    ].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\r\n");
  }

  window.xlsxImporter = { parseExcelFile, buildTemplateCsv };
})();
