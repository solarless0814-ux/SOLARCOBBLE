#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildClientPacks, repoUrlToRawPackUrl } from "./build-client-packs.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const CONFIG_PATH = path.join(ROOT, "pack.config.json");

function runGit(args, { inherit = false, allowFail = false } = {}) {
  try {
    return execFileSync("git", args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    if (allowFail) return "";
    throw err;
  }
}

async function main() {
  const rl = readline.createInterface({ input, output });
  try {
    console.log("======================================================");
    console.log("   CobblePack GitHub 최초 연결 & 배포 파일 생성 마법사");
    console.log("======================================================\n");
    console.log("먼저 GitHub(https://github.com/new)에서 빈 Public 저장소를 하나 만들어 주세요.");
    console.log("(※ README, .gitignore 등은 체크하지 말고 완전 빈 저장소로 만드시면 편합니다.)\n");

    const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));

    // 1. Git 사용자 이름/이메일 확인 (미설정 시 커밋 실패 방지)
    let gitName = runGit(["config", "user.name"], { allowFail: true }).trim();
    let gitEmail = runGit(["config", "user.email"], { allowFail: true }).trim();
    if (!gitName) {
      gitName = (await rl.question("Git 커밋에 표시할 이름(닉네임, 예: hanby): ")).trim() || "hanby";
      runGit(["config", "user.name", gitName]);
    }
    if (!gitEmail) {
      gitEmail =
        (await rl.question("Git 커밋용 이메일(GitHub 가입 이메일): ")).trim() ||
        `${gitName}@users.noreply.github.com`;
      runGit(["config", "user.email", gitEmail]);
    }

    // 2. GitHub 저장소 URL 입력
    const defaultRepo = cfg.githubRepoUrl ? ` [현재: ${cfg.githubRepoUrl}]` : "";
    const rawRepo = (
      await rl.question(`GitHub 저장소 URL을 입력해 주세요${defaultRepo}\n(예: https://github.com/아이디/cobble-modpack): `)
    ).trim();
    const repoUrl = rawRepo || cfg.githubRepoUrl;

    if (!repoUrl) {
      console.error("\n저장소 URL이 비어 있습니다. 취소합니다.");
      process.exit(1);
    }

    // URL 검증
    const packUrl = repoUrlToRawPackUrl(repoUrl, cfg.githubBranch || "main");

    // 3. pack.config.json 저장
    cfg.githubRepoUrl = repoUrl.replace(/\.git$/i, "").replace(/\/+$/, "");
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + "\n", "utf8");

    // 3-1. 실제 GitHub 주소로 distribution.json / pack.toml 재동기화
    console.log("\n[진행] 실제 GitHub 주소로 모드팩 인덱스(pack.toml / distribution.json) 갱신 중...");
    execFileSync(process.execPath, [path.join(__dirname, "sync-mods.mjs")], {
      cwd: ROOT,
      stdio: "inherit",
    });

    // 3-2. 전용 런처(cobble-launcher)가 옆 폴더에 있으면 distributionUrl 자동 연결
    const distroUrl = packUrl.replace(/\/pack\.toml$/, "/distribution.json");
    const launcherCfgPath = path.resolve(ROOT, "..", "cobble-launcher", "app", "launcher.config.json");
    if (fs.existsSync(launcherCfgPath)) {
      const lCfg = JSON.parse(fs.readFileSync(launcherCfgPath, "utf8"));
      lCfg.distributionUrl = distroUrl;
      fs.writeFileSync(launcherCfgPath, JSON.stringify(lCfg, null, 2) + "\n", "utf8");
      console.log(`\n[완료] 전용 런처(cobble-launcher) 자동 연결됨!`);
      console.log(`  - distributionUrl : ${distroUrl}`);
      console.log(`  - 이제 cobble-launcher 폴더의 '빌드_전용런처_EXE.bat'을 실행하면 배포용 .exe가 생성됩니다!`);
    }

    // 4. git remote 연결
    const remotes = runGit(["remote"], { allowFail: true }).split(/\r?\n/).map((s) => s.trim());
    if (remotes.includes("origin")) {
      runGit(["remote", "set-url", "origin", cfg.githubRepoUrl + ".git"]);
    } else {
      runGit(["remote", "add", "origin", cfg.githubRepoUrl + ".git"]);
    }
    console.log(`\n[완료] Git 원격 저장소 연결됨: ${cfg.githubRepoUrl}.git`);

    // 5. 유저 배포 파일(dist/) 생성
    const out = buildClientPacks();
    console.log("\n[완료] 유저 배포용 파일이 dist/ 폴더에 생성되었습니다!");
    console.log(`  - Prism Launcher용 : ${out.prismZipPath}`);
    console.log(`  - Modrinth App용   : ${out.mrpackPath}`);
    console.log(`  - 유저 설치 안내문 : ${out.guidePath}`);
    console.log(`  - pack.toml URL    : ${packUrl}`);

    // 6. 최초 커밋 & 푸시
    const answer = (await rl.question("\n지금 바로 GitHub에 최초 업로드를 진행할까요? (Y/n): "))
      .trim()
      .toLowerCase();

    if (answer === "" || answer === "y" || answer === "yes") {
      runGit(["add", "."], { inherit: true });
      const status = runGit(["status", "--porcelain"]).trim();
      if (status) {
        runGit(["commit", "-m", "Initial CobblePack setup"], { inherit: true });
      }
      console.log("\nGitHub로 업로드 중... (처음이라면 브라우저 로그인 창이 뜰 수 있습니다)");
      runGit(["push", "-u", "origin", cfg.githubBranch || "main"], { inherit: true });
      console.log("\n======================================================");
      console.log("  GitHub 최초 업로드 완료!");
      console.log("  이제 dist/ 폴더 안의 파일과 안내문을 유저들에게 공유하세요.");
      console.log("  앞으로 모드를 수정한 뒤에는 '2_모드_업데이트_및_배포.bat'만 실행하면 됩니다!");
      console.log("======================================================");
    } else {
      console.log("\n로컬 설정만 저장했습니다. 준비되면 '2_모드_업데이트_및_배포.bat'을 실행하세요.");
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error("\n오류가 발생했습니다:", err.message);
  process.exit(1);
});
