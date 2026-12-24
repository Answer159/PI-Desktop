import { ZipReader, Uint8ArrayReader, type FileEntry } from "@zip.js/zip.js/index-native.js";

function valid(condition: unknown): asserts condition {
  if (!condition) throw new Error("Unsupported or oversized document");
}

function nodes(root: Element | Document, tag: string) {
  return Array.from(root.getElementsByTagNameNS("*", tag));
}

function plainText(root: Element) {
  return nodes(root, "t").map(t => t.textContent).join("");
}

export async function documentExcerpt(file: File): Promise<string> {
  valid(/\.(docx|xlsx)$/i.test(file.name) && file.size > 0 && file.size <= 5 * 1024 * 1024);
  const data = new Uint8Array(await file.arrayBuffer());
  valid(data[0] === 80 && data[1] === 75 && data[2] === 3 && data[3] === 4);
  const archive = new ZipReader(new Uint8ArrayReader(data), {
    useWebWorkers: false, checkSignature: true, checkOverlappingEntry: true, strictness: "strict",
  });
  const parts = new Map<string, FileEntry>();
  let budget = 12 * 1024 * 1024;
  let count = 0;
  let tags = 100000;
  let output = "";
  const add = (text: string) => {
    valid(output.length + text.length <= 65536);
    output += text;
  };
  async function read(path: string, expected: string) {
    const entry = parts.get(path);
    valid(entry && entry.uncompressedSize <= 5 * 1024 * 1024);
    parts.delete(path);
    // Never trust the declared size or write ZIP entries to disk.
    const bytes = new Uint8Array(entry.uncompressedSize);
    let written = 0;
    await entry.getData(new WritableStream<Uint8Array>({
      write(chunk) {
        bytes.set(chunk, written);
        written += chunk.length;
      },
    }));
    valid(written === bytes.length);
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    valid(!/\0|<!\s*(DOCTYPE|ENTITY)|<\?(?!xml\s)/i.test(xml));
    tags -= xml.split("<", tags + 2).length - 1;
    valid(tags >= 0);
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    valid(doc.documentElement.localName === expected && !nodes(doc, "parsererror").length);
    const walk = (node: Element, depth: number) => {
      valid(depth < 48);
      for (const child of node.children) walk(child, depth + 1);
    };
    walk(doc.documentElement, 0);
    return doc;
  }
  try {
    for await (const part of archive.getEntriesGenerator()) {
      budget -= part.uncompressedSize;
      valid(++count <= 512 && budget >= 0 && !part.encrypted && !parts.has(part.filename));
      valid(!/(^\/|\\|:|\0|\.\.|vbaProject|activeX|embeddings\/|\.bin$)/i.test(part.filename));
      if (!part.directory) parts.set(part.filename, part);
    }
    const types = await read("[Content_Types].xml", "Types");
    for (const item of types.documentElement.children) {
      valid(!/macroEnabled|activeX|oleObject|vbaProject/i.test(item.getAttribute("ContentType") ?? ""));
    }
    if (/\.docx$/i.test(file.name)) {
      const document = await read("word/document.xml", "document");
      for (const element of nodes(document, "*")) {
        switch (element.localName) {
          case "tr": case "br": case "cr": add("\n"); break;
          case "tab": add("\t"); break;
          case "p": if (element.parentElement?.localName !== "tc") add("\n"); break;
          case "tc": if (element.previousElementSibling?.localName === "tc") add("\t"); break;
          case "t": add(element.textContent ?? ""); break;
        }
      }
    } else {
      const book = await read("xl/workbook.xml", "workbook");
      const links = await read("xl/_rels/workbook.xml.rels", "Relationships");
      const sheets = new Map(nodes(links, "Relationship").map(link =>
        [link.getAttribute("Id"), link.getAttribute("Target")]));
      const strings = parts.has("xl/sharedStrings.xml")
        ? nodes(await read("xl/sharedStrings.xml", "sst"), "si").map(plainText) : [];
      for (const sheet of nodes(book, "sheet")) {
        const id = Array.from(sheet.attributes).find(attr => attr.localName === "id")?.value;
        const path = id && sheets.get(id);
        valid(path && /^(\/xl\/)?worksheets\/[\w-]+\.xml$/.test(path));
        const page = await read(path.startsWith("/") ? path.slice(1) : "xl/" + path, "worksheet");
        add("[" + sheet.getAttribute("name") + "]\n");
        for (const row of nodes(page, "row")) {
          for (const cell of row.children) {
            if (cell.localName !== "c") continue;
            // Only use cached values. Never evaluate formulas or resolve links.
            const type = cell.getAttribute("t");
            let value = nodes(cell, "v")[0]?.textContent ?? "";
            if (type === "inlineStr") value = plainText(cell);
            if (type === "s") {
              valid(/^\d+$/.test(value) && Number(value) < strings.length);
              value = strings[Number(value)]!;
            }
            if (type === "b" && value) value = value === "1" ? "TRUE" : "FALSE";
            if (value) add((cell.getAttribute("r") ?? "") + "=" + value + "\t");
          }
          add("\n");
        }
      }
    }
    valid(output.trim() && new TextEncoder().encode(output).length <= 65536);
    return ("[" + JSON.stringify(file.name) + "]\n" + output.trim()).replace(/[\uE000-\uF8FF\u202A-\u202E\u2066-\u2069]/g, "");
  } finally {
    await archive.close();
  }
}
