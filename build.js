/**
 * Build Script — FB Asset Uploader v3.2
 * Obfuscate JS files for distribution
 * Output: ./obfuscator_out_put/
 */

const fs = require("fs");
const path = require("path");
const JavaScriptObfuscator = require("javascript-obfuscator");

// ── Config ──
const SRC_DIR = __dirname;
const OUT_DIR = path.join(SRC_DIR, "obfuscator_out_put");
const MAPS_DIR = path.join(SRC_DIR, "_sourcemaps"); // Source maps riêng, KHÔNG deploy

// Obfuscation config — Medium level, MV3-safe
const OBFUSCATOR_CONFIG = {
  // ── Core ──
  compact: true,
  simplify: true,
  target: "browser",

  // ── Control Flow ──
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.5,

  // ── Dead Code ──
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.3,

  // ── Identifiers ──
  identifierNamesGenerator: "hexadecimal",
  renameGlobals: false,
  renameProperties: false,

  // ── String Array ──
  stringArray: true,
  stringArrayCallsTransform: true,
  stringArrayCallsTransformThreshold: 0.5,
  stringArrayEncoding: ["base64"],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersCount: 2,
  stringArrayWrappersChainedCalls: true,
  stringArrayWrappersParameterMaxCount: 4,
  stringArrayWrappersType: "function",
  stringArrayThreshold: 0.75,

  // ── Safety — MV3 CRITICAL ──
  selfDefending: false,        // MUST be false — uses Function() constructor
  disableConsoleOutput: false,  // Keep console.log for debugging
  debugProtection: false,       // MUST be false for extensions
  debugProtectionInterval: 0,

  // ── Source Map ──
  sourceMap: true,
  sourceMapMode: "separate",

  // ── Other ──
  numbersToExpressions: true,
  splitStrings: true,
  splitStringsChunkLength: 10,
  transformObjectKeys: true,
  unicodeEscapeSequence: false,
};

// Files to obfuscate (heavy)
const OBFUSCATE_FILES = ["content.js", "popup.js"];

// Files to copy as-is
const COPY_FILES = ["background.js", "popup.html", "style.css", "manifest.json"];

// Directories to copy
const COPY_DIRS = ["icons", "vendor"];

// ── Helpers ──
function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function copyDir(src, dest) {
  ensureDir(dest);
  const entries = fs.readdirSync(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ── Main Build ──
function build() {
  console.log("═══════════════════════════════════════════");
  console.log(" FB Asset Uploader v3.2 — Build (Obfuscate)");
  console.log("═══════════════════════════════════════════\n");

  // Clean output
  if (fs.existsSync(OUT_DIR)) {
    fs.rmSync(OUT_DIR, { recursive: true, force: true });
    console.log("🗑  Cleaned old output directory");
  }
  if (fs.existsSync(MAPS_DIR)) {
    fs.rmSync(MAPS_DIR, { recursive: true, force: true });
  }
  ensureDir(OUT_DIR);
  ensureDir(MAPS_DIR);
  console.log(`📁 Output: ${OUT_DIR}`);
  console.log(`📄 Source maps: ${MAPS_DIR}\n`);

  // 1. Obfuscate JS files
  console.log("── Obfuscating JS ──");
  for (const file of OBFUSCATE_FILES) {
    const srcPath = path.join(SRC_DIR, file);
    const outPath = path.join(OUT_DIR, file);
    const mapPath = path.join(MAPS_DIR, `${file}.map`);

    if (!fs.existsSync(srcPath)) {
      console.log(`⚠️  Skip: ${file} (not found)`);
      continue;
    }

    const source = fs.readFileSync(srcPath, "utf-8");
    const srcSize = Buffer.byteLength(source, "utf-8");

    console.log(`  🔒 ${file} (${formatSize(srcSize)})...`);

    const startTime = Date.now();
    const result = JavaScriptObfuscator.obfuscate(source, {
      ...OBFUSCATOR_CONFIG,
      sourceMapFileName: `${file}.map`,
      inputFileName: file,
    });

    const obfuscatedCode = result.getObfuscatedCode();
    const sourceMap = result.getSourceMap();
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    const outSize = Buffer.byteLength(obfuscatedCode, "utf-8");

    fs.writeFileSync(outPath, obfuscatedCode, "utf-8");
    if (sourceMap) {
      fs.writeFileSync(mapPath, sourceMap, "utf-8");
    }

    const ratio = ((outSize / srcSize) * 100).toFixed(0);
    console.log(`     ✅ Done in ${elapsed}s → ${formatSize(outSize)} (${ratio}% of original)`);
    if (sourceMap) {
      console.log(`     📄 Source map: ${file}.map (${formatSize(Buffer.byteLength(sourceMap, "utf-8"))})`);
    }
  }

  // 2. Copy static files
  console.log("\n── Copying Static Files ──");
  for (const file of COPY_FILES) {
    const srcPath = path.join(SRC_DIR, file);
    const outPath = path.join(OUT_DIR, file);

    if (!fs.existsSync(srcPath)) {
      console.log(`  ⚠️  Skip: ${file} (not found)`);
      continue;
    }

    fs.copyFileSync(srcPath, outPath);
    console.log(`  📋 ${file}`);
  }

  // 3. Copy directories
  console.log("\n── Copying Directories ──");
  for (const dir of COPY_DIRS) {
    const srcPath = path.join(SRC_DIR, dir);
    const outPath = path.join(OUT_DIR, dir);

    if (!fs.existsSync(srcPath)) {
      console.log(`  ⚠️  Skip: ${dir}/ (not found)`);
      continue;
    }

    copyDir(srcPath, outPath);
    const count = fs.readdirSync(outPath).length;
    console.log(`  📁 ${dir}/ (${count} files)`);
  }

  // 4. Summary
  console.log("\n═══════════════════════════════════════════");
  console.log(" ✅ BUILD COMPLETE");
  console.log(`    Output: ${OUT_DIR}`);
  console.log("    Load extension từ folder này để test.");
  console.log("═══════════════════════════════════════════\n");
}

// Run
build();
