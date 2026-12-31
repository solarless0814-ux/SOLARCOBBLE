#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const CONFIG_PATH = path.join(ROOT, "pack.config.json");
const BOOTSTRAP_PATH = path.join(ROOT, "tools", "packwiz-installer-bootstrap.jar");
const DIST_DIR = path.join(ROOT, "dist");

// ---- Minimal pure-Node ZIP builder (POSIX '/' paths, standard CRC32 + Deflate) ----
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  // entries: [{ name: "a/b.txt", data: Buffer, store?: boolean }]
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(now.getFullYear(), 1980) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, "/"), "utf8");
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, "utf8");
    const checksum = crc32(rawBuf);
    const useStore = Boolean(entry.store) || rawBuf.length === 0;
    const compBuf = useStore ? rawBuf : zlib.deflateRawSync(rawBuf, { level: 9 });
    const method = useStore ? 0 : 8;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

export function repoUrlToRawPackUrl(repoUrl, branch = "main") {
  const cleaned = String(repoUrl || "").trim().replace(/\/+$/, "");
  // Already a direct pack.toml URL
  if (cleaned.endsWith("/pack.toml")) return cleaned;

  // SSH format: git@github.com:user/repo(.git)
  const sshMatch = cleaned.match(/^git@github\.com:([^/]+)\/([^/]+?)(?:\.git)?$/i);
  if (sshMatch) {
    return `https://raw.githubusercontent.com/${sshMatch[1]}/${sshMatch[2]}/${branch}/pack.toml`;
  }

  // HTTPS format: https://github.com/user/repo(.git)
  const httpsMatch = cleaned.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/i);
  if (httpsMatch) {
    return `https://raw.githubusercontent.com/${httpsMatch[1]}/${httpsMatch[2]}/${branch}/pack.toml`;
  }

  throw new Error(
    `GitHub 저장소 URL 형식을 인식할 수 없습니다: "${repoUrl}"\n예시: https://github.com/아이디/저장소이름`
  );
}

export function buildClientPacks({ packUrlOverride = null } = {}) {
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  if (!fs.existsSync(BOOTSTRAP_PATH)) {
    throw new Error(`부트스트래퍼 JAR를 찾을 수 없습니다: ${BOOTSTRAP_PATH}`);
  }

  const packUrl =
    packUrlOverride ||
    (cfg.githubRepoUrl ? repoUrlToRawPackUrl(cfg.githubRepoUrl, cfg.githubBranch || "main") : null);

  if (!packUrl) {
    throw new Error(
      "GitHub 저장소 주소가 아직 설정되지 않았습니다. 먼저 '1_깃헙_최초연결.bat'을 실행하거나 --pack-url 옵션을 지정해 주세요."
    );
  }

  const packName = cfg.name || "CobblePack";
  const safeFileBase = packName.replace(/[^a-zA-Z0-9._-]+/g, "_");
  const bootstrapBuf = fs.readFileSync(BOOTSTRAP_PATH);

  fs.mkdirSync(DIST_DIR, { recursive: true });

  // 1) Prism Launcher (.zip) — 100% 원클릭 자동 업데이트 포함
  const mmcPackJson = JSON.stringify(
    {
      components: [
        {
          cachedName: "Minecraft",
          importance: "required",
          uid: "net.minecraft",
          version: cfg.minecraft,
        },
        {
          cachedName: "NeoForge",
          importance: "required",
          uid: "net.neoforged",
          version: cfg.neoforge,
        },
      ],
      formatVersion: 1,
    },
    null,
    2
  );

  const instanceCfg = [
    `[General]`,
    `ConfigVersion=1.2`,
    `InstanceType=OneSix`,
    `MCLaunchMethod=LauncherPart`,
    `OverrideCommands=true`,
    `PreLaunchCommand="$INST_JAVA" -jar packwiz-installer-bootstrap.jar ${packUrl}`,
    `iconKey=neoforge`,
    `name=${packName}`,
    ``,
  ].join("\n");

  const prismZipPath = path.join(DIST_DIR, `${safeFileBase}-PrismLauncher.zip`);
  const prismZip = buildZip([
    { name: "mmc-pack.json", data: mmcPackJson },
    { name: "instance.cfg", data: instanceCfg },
    { name: "minecraft/packwiz-installer-bootstrap.jar", data: bootstrapBuf, store: true },
  ]);
  fs.writeFileSync(prismZipPath, prismZip);

  // 2) Modrinth App (.mrpack)
  const modrinthIndexJson = JSON.stringify(
    {
      formatVersion: 1,
      game: "minecraft",
      versionId: cfg.version || "1.0.0",
      name: packName,
      summary: `${packName} 자동 업데이트 모드팩 (MC ${cfg.minecraft} / NeoForge ${cfg.neoforge})`,
      files: [],
      dependencies: {
        minecraft: cfg.minecraft,
        neoforge: cfg.neoforge,
      },
    },
    null,
    2
  );

  const mrpackPath = path.join(DIST_DIR, `${safeFileBase}-Modrinth.mrpack`);
  const mrpackZip = buildZip([
    { name: "modrinth.index.json", data: modrinthIndexJson },
    { name: "overrides/packwiz-installer-bootstrap.jar", data: bootstrapBuf, store: true },
  ]);
  fs.writeFileSync(mrpackPath, mrpackZip);

  // 3) 유저 공유용 설치 안내 텍스트
  const modrinthHookCmd = `java -jar packwiz-installer-bootstrap.jar ${packUrl}`;
  const guidePath = path.join(DIST_DIR, "유저_설치안내.txt");
  const guideText = [
    `======================================================`,
    `  ${packName} 자동 업데이트 설치 안내 (MC ${cfg.minecraft} / NeoForge ${cfg.neoforge})`,
    `======================================================`,
    ``,
    `[방법 1 - 가장 추천] Prism Launcher (설치 1번이면 완전 자동!)`,
    `  1. Prism Launcher 설치 및 마인크래프트 계정 로그인`,
    `     (https://prismlauncher.org/)`,
    `  2. 상단 [인스턴스 추가] -> [Zip에서 가져오기] 선택`,
    `  3. 같이 받은 '${path.basename(prismZipPath)}' 파일 선택 후 확인`,
    `  4. 끝! 이제 게임을 실행할 때마다 모드가 자동으로 최신화됩니다.`,
    ``,
    `[방법 2] Modrinth App 사용 시`,
    `  1. Modrinth App 설치 및 로그인 (https://modrinth.com/app)`,
    `  2. 좌측 [+] (새 인스턴스) -> [파일에서 가져오기(Import from file)] 클릭`,
    `  3. 같이 받은 '${path.basename(mrpackPath)}' 파일 선택`,
    `  4. 생성된 인스턴스의 설정(톱니바퀴) -> [Hooks (실행 훅)] 메뉴 이동`,
    `  5. 'Custom launch hooks' 활성화 후 [Pre-launch] 칸에 아래 한 줄 붙여넣기:`,
    ``,
    `     ${modrinthHookCmd}`,
    ``,
    `  6. 끝! 이후 [Play]를 누를 때마다 최신 모드가 자동 다운로드됩니다.`,
    `     (※ Windows에서 java 명령을 못 찾는다는 오류가 뜨면 Java 21을 설치해 주세요)`,
    ``,
    `------------------------------------------------------`,
    `자동 업데이트 주소: ${packUrl}`,
    `------------------------------------------------------`,
    ``,
  ].join("\r\n");
  fs.writeFileSync(guidePath, guideText, "utf8");

  return { prismZipPath, mrpackPath, guidePath, packUrl };
}

// Direct CLI execution
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = process.argv.slice(2);
  const urlIdx = args.indexOf("--pack-url");
  const packUrlOverride = urlIdx >= 0 ? args[urlIdx + 1] : null;
  try {
    const out = buildClientPacks({ packUrlOverride });
    console.log("\n유저 배포용 파일 생성 완료!");
    console.log(`- Prism Launcher용 : ${out.prismZipPath}`);
    console.log(`- Modrinth App용   : ${out.mrpackPath}`);
    console.log(`- 유저 설치 안내문 : ${out.guidePath}`);
    console.log(`- pack.toml URL    : ${out.packUrl}\n`);
  } catch (err) {
    console.error("오류:", err.message);
    process.exit(1);
  }
}
