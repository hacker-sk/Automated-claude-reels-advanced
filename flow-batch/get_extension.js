// Downloads the ZAPI FLOW extension (Chrome Web Store .crx) and unpacks it into extension/zapi-flow.
// Pure Node (no curl / unzip needed), so it behaves the same on Windows, Linux and macOS. Skips the download when manifest.json is already there.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const EXT_ID = process.env.ZAPI_EXT_ID || "debadkiomlbdambamdpdlgdkgnedcjil";
const DEST = path.resolve(process.env.ZAPI_EXT_DIR || path.join(__dirname, "extension", "zapi-flow"));
const URL_CRX = "https://clients2.google.com/service/update2/crx?response=redirect&prodversion=126.0&acceptformat=crx2,crx3&x=id%3D" + EXT_ID + "%26uc";

// A .crx is a zip with a small header in front of it. Returns the zip part.
function stripCrxHeader(buf) {
  if (buf.length < 16 || buf.toString("latin1", 0, 4) !== "Cr24") return buf; // already a plain zip
  const ver = buf.readUInt32LE(4);
  if (ver === 3) return buf.subarray(12 + buf.readUInt32LE(8));
  if (ver === 2) return buf.subarray(16 + buf.readUInt32LE(8) + buf.readUInt32LE(12));
  throw new Error("Unknown CRX version " + ver);
}

function extractZip(buf, dest) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("Not a zip file (end record not found)");
  const count = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  const root = path.resolve(dest) + path.sep;
  let written = 0;
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Bad zip directory");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    if (name.endsWith("/")) continue;
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const data = buf.subarray(start, start + csize);
    const out = method === 0 ? data : zlib.inflateRawSync(data);
    const target = path.resolve(dest, name);
    if (target.indexOf(root) !== 0) continue; // never write outside the destination
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, out);
    written++;
  }
  return written;
}

async function main() {
  const manifest = path.join(DEST, "manifest.json");
  if (!fs.existsSync(manifest)) {
    console.log("Downloading the ZAPI FLOW extension ...");
    const res = await fetch(URL_CRX, { redirect: "follow" });
    if (!res.ok) throw new Error("Extension download failed: HTTP " + res.status);
    const crx = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(DEST, { recursive: true });
    const n = extractZip(stripCrxHeader(crx), DEST);
    console.log("Extension unpacked: " + n + " files");
  } else {
    console.log("Extension already present");
  }
  fs.rmSync(path.join(DEST, "_metadata"), { recursive: true, force: true });
  const mf = JSON.parse(fs.readFileSync(manifest, "utf8"));
  console.log("ZAPI FLOW extension version " + mf.version);
}

if (require.main === module) main().catch((e) => { console.error(e.message || e); process.exit(1); });
module.exports = { stripCrxHeader, extractZip };
