#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const CONFIG_PATH = path.join(ROOT, "pack.config.json");
const MODS_OUT_DIR = path.join(ROOT, "mods");
const NEOFORGE_DIR = path.join(ROOT, "neoforge");

const USER_AGENT = "cobble-modpack-sync/1.1 (packwiz+helios)";
const GITHUB_WARN_BYTES = 95 * 1024 * 1024; // 95 MiB (GitHub hard limit is 100 MiB)

function fileHash(filePath, algo) {
  const hash = crypto.createHash(algo);
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function tomlStr(str) {
  return JSON.stringify(String(str));
}

function sanitizeSlug(name) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "mod"
  );
}

function getRawBaseUrl(repoUrl, branch = "main") {
  const cleaned = String(repoUrl || "").trim().replace(/\/+$/, "");
  if (!cleaned) {
    return "https://raw.githubusercontent.com/YOUR_GITHUB_ID/YOUR_REPO/main";
  }
  const sshMatch = cleaned.match(/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/i);
  if (sshMatch) {
    return `https://raw.githubusercontent.com/${sshMatch[1]}/${sshMatch[2]}/${branch}`;
  }
  const httpsMatch = cleaned.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/i);
  if (httpsMatch) {
    return `https://raw.githubusercontent.com/${httpsMatch[1]}/${httpsMatch[2]}/${branch}`;
  }
  return cleaned;
}

function encodeRelUrl(baseUrl, relPath) {
  const encoded = relPath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `${baseUrl}/${encoded}`;
}

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      "User-Agent": USER_AGENT,
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} (${url}): ${body.slice(0, 200)}`);
  }
  return res.json();
}

async function fetchNeoForgeInstallerMeta(neoforgeVersion) {
  const baseUrl = `https://maven.neoforged.net/releases/net/neoforged/neoforge/${neoforgeVersion}/neoforge-${neoforgeVersion}-installer.jar`;
  const [md5Res, headRes] = await Promise.all([
    fetch(`${baseUrl}.md5`, { headers: { "User-Agent": USER_AGENT } }),
    fetch(baseUrl, { method: "HEAD", headers: { "User-Agent": USER_AGENT } }),
  ]);
  if (!md5Res.ok || !headRes.ok) {
    throw new Error(`NeoForge ${neoforgeVersion} 인스톨러 메타데이터 조회 실패`);
  }
  const md5 = (await md5Res.text()).trim();
  const size = Number(headRes.headers.get("content-length") || 0);
  return { url: baseUrl, md5, size };
}

function walkFiles(baseDir, relPrefix = "") {
  if (!fs.existsSync(baseDir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    const abs = path.join(baseDir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...walkFiles(abs, rel));
    } else if (entry.isFile()) {
      results.push({ abs, rel });
    }
  }
  return results;
}

function resolveSide(project) {
  const c = project?.client_side || "required";
  const s = project?.server_side || "required";
  if (c !== "unsupported" && s === "unsupported") return "client";
  if (c === "unsupported" && s !== "unsupported") return "server";
  return "both";
}

function runGit(args, options = {}) {
  return execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: options.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
  });
}

async function main() {
  const args = process.argv.slice(2);
  const shouldPush = args.includes("--push");
  const msgIdx = args.indexOf("--message");
  const customMessage = msgIdx >= 0 ? args[msgIdx + 1] : null;

  if (!fs.existsSync(CONFIG_PATH)) {
    console.error("pack.config.json 파일을 찾을 수 없습니다.");
    process.exit(1);
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  const sourceModsDir = cfg.sourceModsDir;

  if (!fs.existsSync(sourceModsDir)) {
    console.error(`원본 모드 폴더가 존재하지 않습니다: ${sourceModsDir}`);
    process.exit(1);
  }

  console.log(`\n[1/5] 원본 모드 폴더 스캔 중: ${sourceModsDir}`);
  const jarEntries = fs
    .readdirSync(sourceModsDir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.toLowerCase().endsWith(".jar"))
    .sort((a, b) => a.name.localeCompare(b.name));

  const jarInfos = jarEntries.map((d) => {
    const abs = path.join(sourceModsDir, d.name);
    const stat = fs.statSync(abs);
    return {
      filename: d.name,
      abs,
      size: stat.size,
      sha512: fileHash(abs, "sha512"),
      md5: fileHash(abs, "md5"),
    };
  });

  console.log(`      총 ${jarInfos.length}개의 .jar 파일 발견`);

  console.log("[2/5] Modrinth API로 공식 모드 조회 중...");
  let versionMap = {};
  if (jarInfos.length > 0) {
    versionMap = await fetchJson("https://api.modrinth.com/v2/version_files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hashes: jarInfos.map((j) => j.sha512),
        algorithm: "sha512",
      }),
    });
  }

  const projectIds = [
    ...new Set(
      Object.values(versionMap)
        .map((v) => v.project_id)
        .filter(Boolean)
    ),
  ];

  const projectMap = {};
  if (projectIds.length > 0) {
    const qs = encodeURIComponent(JSON.stringify(projectIds));
    const projects = await fetchJson(`https://api.modrinth.com/v2/projects?ids=${qs}`);
    for (const p of projects) {
      projectMap[p.id] = p;
    }
  }

  console.log("[3/5] mods/ 폴더 동기화 중...");
  fs.mkdirSync(MODS_OUT_DIR, { recursive: true });

  const desiredModFiles = new Set();
  const modrinthList = [];
  const customList = [];
  const usedSlugs = new Set();
  const rawBaseUrl = getRawBaseUrl(cfg.githubRepoUrl, cfg.githubBranch || "main");
  const heliosModModules = [];

  for (const jar of jarInfos) {
    const ver = versionMap[jar.sha512];
    if (ver) {
      const proj = projectMap[ver.project_id];
      const matchedFile =
        ver.files.find((f) => f.hashes?.sha512?.toLowerCase() === jar.sha512) ||
        ver.files.find((f) => f.primary) ||
        ver.files[0];

      let slug = sanitizeSlug(proj?.slug || path.parse(jar.filename).name);
      if (usedSlugs.has(slug)) {
        slug = `${slug}-${ver.project_id.toLowerCase()}`;
      }
      usedSlugs.add(slug);

      const pwFileName = `${slug}.pw.toml`;
      const pwPath = path.join(MODS_OUT_DIR, pwFileName);
      const side = resolveSide(proj);
      const modTitle = proj?.title || path.parse(jar.filename).name;

      const pwContent = [
        `name = ${tomlStr(modTitle)}`,
        `filename = ${tomlStr(jar.filename)}`,
        `side = ${tomlStr(side)}`,
        ``,
        `[download]`,
        `url = ${tomlStr(matchedFile.url)}`,
        `hash-format = "sha512"`,
        `hash = ${tomlStr(jar.sha512)}`,
        ``,
        `[update]`,
        `[update.modrinth]`,
        `mod-id = ${tomlStr(ver.project_id)}`,
        `version = ${tomlStr(ver.id)}`,
        ``,
      ].join("\n");

      fs.writeFileSync(pwPath, pwContent, "utf8");
      desiredModFiles.add(pwFileName);
      modrinthList.push({ title: modTitle, filename: jar.filename, side, pwFileName });

      heliosModModules.push({
        id: `modrinth-${slug}`,
        name: modTitle,
        type: "File",
        artifact: {
          size: jar.size,
          MD5: jar.md5,
          url: matchedFile.url,
          path: `mods/${jar.filename}`,
        },
      });
    } else {
      if (jar.size > GITHUB_WARN_BYTES) {
        const mb = (jar.size / (1024 * 1024)).toFixed(1);
        console.error(
          `오류: 커스텀 모드 '${jar.filename}'의 크기(${mb} MB)가 GitHub 단일 파일 제한(100 MB)에 가깝거나 초과합니다!`
        );
        process.exit(1);
      }

      const destPath = path.join(MODS_OUT_DIR, jar.filename);
      const needCopy =
        !fs.existsSync(destPath) || fileHash(destPath, "sha512") !== jar.sha512;
      if (needCopy) {
        fs.copyFileSync(jar.abs, destPath);
      }
      desiredModFiles.add(jar.filename);
      customList.push({
        filename: jar.filename,
        sizeMB: (jar.size / (1024 * 1024)).toFixed(2),
      });

      heliosModModules.push({
        id: `custom-${sanitizeSlug(path.parse(jar.filename).name)}`,
        name: path.parse(jar.filename).name,
        type: "File",
        artifact: {
          size: jar.size,
          MD5: jar.md5,
          url: encodeRelUrl(rawBaseUrl, `mods/${jar.filename}`),
          path: `mods/${jar.filename}`,
        },
      });
    }
  }

  // 원본 폴더에서 삭제된 모드 정리
  const removedFiles = [];
  for (const existing of fs.readdirSync(MODS_OUT_DIR)) {
    const lower = existing.toLowerCase();
    if ((lower.endsWith(".pw.toml") || lower.endsWith(".jar")) && !desiredModFiles.has(existing)) {
      fs.unlinkSync(path.join(MODS_OUT_DIR, existing));
      removedFiles.push(existing);
    }
  }

  console.log("[4/5] Packwiz (index.toml / pack.toml) 갱신 중...");
  const trackedDirs = ["mods", ...(cfg.extraTrackedDirs || [])];
  const allIndexed = [];
  const extraHeliosFiles = [];
  for (const dirName of trackedDirs) {
    const fullDir = path.join(ROOT, dirName);
    for (const item of walkFiles(fullDir, dirName)) {
      allIndexed.push(item);
      if (dirName !== "mods") {
        const st = fs.statSync(item.abs);
        extraHeliosFiles.push({
          id: `file-${sanitizeSlug(item.rel)}`,
          name: item.rel,
          type: "File",
          artifact: {
            size: st.size,
            MD5: fileHash(item.abs, "md5"),
            url: encodeRelUrl(rawBaseUrl, item.rel),
            path: item.rel,
          },
        });
      }
    }
  }
  allIndexed.sort((a, b) => a.rel.localeCompare(b.rel));

  const indexLines = [`hash-format = "sha256"`, ``];
  for (const item of allIndexed) {
    const h = fileHash(item.abs, "sha256");
    indexLines.push(`[[files]]`);
    indexLines.push(`file = ${tomlStr(item.rel)}`);
    indexLines.push(`hash = ${tomlStr(h)}`);
    if (item.rel.toLowerCase().endsWith(".pw.toml")) {
      indexLines.push(`metafile = true`);
    }
    indexLines.push(``);
  }

  const indexPath = path.join(ROOT, "index.toml");
  fs.writeFileSync(indexPath, indexLines.join("\n"), "utf8");
  const indexHash = fileHash(indexPath, "sha256");

  const packLines = [
    `name = ${tomlStr(cfg.name || "CobblePack")}`,
    `author = ${tomlStr(cfg.author || "Admin")}`,
    `version = ${tomlStr(cfg.version || "1.0.0")}`,
    `pack-format = "packwiz:1.1.0"`,
    ``,
    `[index]`,
    `file = "index.toml"`,
    `hash-format = "sha256"`,
    `hash = ${tomlStr(indexHash)}`,
    ``,
    `[versions]`,
    `minecraft = ${tomlStr(cfg.minecraft)}`,
    `neoforge = ${tomlStr(cfg.neoforge)}`,
    ``,
  ];

  const packPath = path.join(ROOT, "pack.toml");
  fs.writeFileSync(packPath, packLines.join("\n"), "utf8");

  // 5) Helios Launcher용 distribution.json 생성
  console.log("[5/5] 전용 런처용 distribution.json 갱신 중...");
  const nfManifestName = `neoforge-${cfg.neoforge}.json`;
  const nfManifestPath = path.join(NEOFORGE_DIR, nfManifestName);
  if (!fs.existsSync(nfManifestPath)) {
    throw new Error(
      `NeoForge 매니페스트가 없습니다: ${nfManifestPath}\n(.minecraft/versions/neoforge-${cfg.neoforge}/${nfManifestName} 파일을 복사해 주세요)`
    );
  }
  const nfManifestStat = fs.statSync(nfManifestPath);
  const nfManifestMd5 = fileHash(nfManifestPath, "md5");
  const nfInstaller = await fetchNeoForgeInstallerMeta(cfg.neoforge);

  const serverId = `${sanitizeSlug(cfg.name || "cobblepack")}-${cfg.minecraft}`;
  const distribution = {
    version: "1.0.0",
    rss: "",
    servers: [
      {
        id: serverId,
        name: `${cfg.name || "CobblePack"} (${cfg.minecraft})`,
        description: cfg.description || `${cfg.name || "CobblePack"} NeoForge ${cfg.minecraft} 전용 모드팩`,
        icon: "",
        version: cfg.version || "1.0.0",
        address: cfg.serverAddress || "localhost:25565",
        minecraftVersion: cfg.minecraft,
        javaOptions: {
          supported: ">=21.x",
          suggestedMajor: 21,
          distribution: "TEMURIN",
          ram: {
            recommended: cfg.ramRecommendedMB || 4096,
            minimum: cfg.ramMinimumMB || 2048,
          },
        },
        mainServer: true,
        autoconnect: Boolean(cfg.autoconnect),
        modules: [
          {
            id: `net.neoforged:neoforge:${cfg.neoforge}:installer`,
            name: `NeoForge ${cfg.neoforge}`,
            type: "ForgeHosted",
            artifact: {
              size: nfInstaller.size,
              MD5: nfInstaller.md5,
              url: nfInstaller.url,
            },
            subModules: [
              {
                id: `neoforge-${cfg.neoforge}`,
                name: `NeoForge ${cfg.neoforge} Manifest`,
                type: "VersionManifest",
                artifact: {
                  size: nfManifestStat.size,
                  MD5: nfManifestMd5,
                  url: encodeRelUrl(rawBaseUrl, `neoforge/${nfManifestName}`),
                },
              },
            ],
          },
          ...heliosModModules,
          ...extraHeliosFiles,
        ],
      },
    ],
  };

  const distroPath = path.join(ROOT, "distribution.json");
  fs.writeFileSync(distroPath, JSON.stringify(distribution, null, 2) + "\n", "utf8");

  console.log("\n==========================================");
  console.log(`동기화 완료! (MC ${cfg.minecraft} / NeoForge ${cfg.neoforge})`);
  console.log("==========================================");
  console.log(`• Modrinth CDN 링크 모드 (${modrinthList.length}개):`);
  for (const m of modrinthList) {
    console.log(`  - ${m.title} [${m.side}]`);
  }
  console.log(`• GitHub 직접 호스팅 커스텀 모드 (${customList.length}개):`);
  for (const c of customList) {
    console.log(`  - ${c.filename} (${c.sizeMB} MB)`);
  }
  if (removedFiles.length > 0) {
    console.log(`• 제거된 구버전/삭제 모드 (${removedFiles.length}개):`);
    for (const r of removedFiles) {
      console.log(`  - ${r}`);
    }
  }
  console.log(`• Packwiz 인덱스 : pack.toml / index.toml (SHA-256: ${indexHash.slice(0, 12)}...)`);
  console.log(`• 전용 런처 인덱스: distribution.json (${heliosModModules.length}개 모드 등록 완료)`);

  if (shouldPush) {
    console.log("\n[GitHub 배포] 변경 사항 확인 중...");
    let remotes = "";
    try {
      remotes = runGit(["remote"]).trim();
    } catch {
      remotes = "";
    }
    if (!remotes.split(/\r?\n/).includes("origin")) {
      console.error("\n오류: 아직 GitHub 저장소(origin)가 연결되지 않았습니다.");
      console.error("먼저 '1_깃헙_최초연결.bat'을 실행하여 GitHub 저장소를 연결해 주세요!");
      process.exit(1);
    }

    runGit(["add", "pack.toml", "index.toml", "distribution.json", "neoforge", "mods", "pack.config.json"], {
      inherit: true,
    });
    for (const dirName of cfg.extraTrackedDirs || []) {
      if (fs.existsSync(path.join(ROOT, dirName))) {
        runGit(["add", dirName], { inherit: true });
      }
    }

    const status = runGit(["status", "--porcelain"]).trim();
    if (!status) {
      console.log("변경된 내용이 없습니다. 이미 최신 상태입니다!");
      return;
    }

    const now = new Date();
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
      now.getDate()
    ).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(
      now.getMinutes()
    ).padStart(2, "0")}`;
    const commitMsg = customMessage || `Update modpack (${stamp})`;

    runGit(["commit", "-m", commitMsg], { inherit: true });
    const branch = cfg.githubBranch || "main";
    console.log(`\nGitHub(${branch})로 푸시 중...`);
    runGit(["push", "-u", "origin", branch], { inherit: true });
    console.log("\n배포 완료! 전용 런처와 Packwiz 유저 모두 다음 실행 시 자동 업데이트됩니다.");
  }
}

main().catch((err) => {
  console.error("\n오류가 발생했습니다:", err.message);
  process.exit(1);
});
