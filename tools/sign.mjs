// Sign every part in parts/ and write dist/index.json and dist/<id>-<version>.json.
// The Ed25519 private key comes from the PART_SIGNING_KEY secret (base64 of the 32-byte seed).
// The app checks: sha256 of the bundle file, and the signature over
// "prismrelay-part-v1\n{id}\n{version}\n{hostApi}\n{sha256}".
import { createHash, createPrivateKey, sign } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const seedText = process.env.PART_SIGNING_KEY;
if (!seedText) {
  console.error("PART_SIGNING_KEY is not set");
  process.exit(1);
}
const seed = Buffer.from(seedText.trim(), "base64");
if (seed.length !== 32) {
  console.error("PART_SIGNING_KEY must be 32 bytes (base64)");
  process.exit(1);
}
const key = createPrivateKey({
  key: Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    seed,
  ]),
  format: "der",
  type: "pkcs8",
});

const root = process.cwd();
const out = join(root, "dist");
mkdirSync(out, { recursive: true });
const entries = [];
for (const id of readdirSync(join(root, "parts")).sort()) {
  const dir = join(root, "parts", id);
  const manifest = JSON.parse(readFileSync(join(dir, "part.json"), "utf8"));
  if (manifest.id !== id)
    throw new Error(`part.json id ${manifest.id} does not match folder ${id}`);
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version))
    throw new Error(`bad version ${manifest.version}`);
  const code = readFileSync(join(dir, manifest.entry), "utf8");
  const bundle = JSON.stringify({ manifest, code });
  const sha256 = createHash("sha256").update(bundle, "utf8").digest("hex");
  const text = `prismrelay-part-v1\n${manifest.id}\n${manifest.version}\n${manifest.hostApi}\n${sha256}`;
  const signature = sign(null, Buffer.from(text, "utf8"), key).toString(
    "base64",
  );
  const file = `${id}-${manifest.version}.json`;
  writeFileSync(join(out, file), bundle);
  entries.push({
    id,
    version: manifest.version,
    hostApi: manifest.hostApi,
    sha256,
    file,
    signature,
  });
}
writeFileSync(
  join(out, "index.json"),
  JSON.stringify({ parts: entries }, null, 2) + "\n",
);
for (const e of entries) console.log(`signed ${e.id} ${e.version}`);
