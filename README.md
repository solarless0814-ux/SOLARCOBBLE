# CobblePack 자동 업데이트 모드팩 (Packwiz + GitHub)

**Minecraft 1.21.1 / NeoForge 21.1.268** 환경의 모드팩을 GitHub와 연동해, 관리자가 모드를 수정하고 배포하면 **유저들이 게임을 실행할 때마다 자동으로 모드가 추가·업데이트·삭제**되도록 구성한 프로젝트입니다.

---

## 어떻게 동작하나요?

- **Modrinth 공식 등록 모드 (현재 9개):** `Cobblemon`(141MB), `mega_showdown`(20MB) 등 대용량 파일은 GitHub에 올리지 않고 가벼운 `.pw.toml` 링크 파일만 올립니다. 유저는 Modrinth 공식 CDN에서 초고속으로 직접 다운로드합니다.
- **자체 제작 / 커스텀 모드 (현재 1개):** `cobble-1.0-SNAPSHOT.jar`처럼 Modrinth에 없는 모드는 자동으로 `mods/` 폴더에 복사되어 GitHub에서 직접 배포됩니다.
- **자동 동기화:** 유저의 Prism Launcher 또는 Modrinth App이 게임 실행 직전에 `packwiz-installer-bootstrap.jar`를 실행하여 GitHub의 `pack.toml`과 비교한 뒤, 변경된 모드만 자동으로 동기화합니다.

---

## 1. 관리자 최초 설정 (딱 1번만)

1. [GitHub 새 저장소 만들기](https://github.com/new)에서 **Public(공개)** 저장소를 하나 생성합니다.
   - *Initialize this repository(README, .gitignore 등)는 체크하지 않고 빈 저장소로 만드세요.*
2. 이 폴더의 **`1_깃헙_최초연결.bat`**을 더블클릭합니다.
3. 방금 만든 GitHub 저장소 주소(예: `https://github.com/아이디/cobble-modpack`)를 입력합니다.
4. GitHub 로그인 창이 뜨면 로그인을 완료합니다.
5. 완료되면 **`dist/`** 폴더 안에 유저들에게 배포할 파일 3개가 자동 생성됩니다:
   - `CobblePack-PrismLauncher.zip` *(Prism Launcher 원클릭 설치용 — 가장 추천)*
   - `CobblePack-Modrinth.mrpack` *(Modrinth App 설치용)*
   - `유저_설치안내.txt` *(유저들에게 복붙해서 전달할 안내문)*

---

## 2. 평상시 모드 업데이트 방법 (매번 5초 컷!)

1. 평소처럼 **`C:\Users\hanby\AppData\Roaming\.minecraft\mods`** 폴더에서 모드를 추가·교체·삭제합니다.
   - `cobble-1.0-SNAPSHOT.jar`를 새 빌드로 덮어써도 파일 해시 변경을 자동 감지합니다.
   - 새 Modrinth 모드를 넣으면 자동으로 Modrinth CDN 링크로 변환됩니다.
   - 모드를 삭제하면 유저 폴더에서도 자동으로 삭제됩니다.
2. 이 폴더의 **`2_모드_업데이트_및_배포.bat`**을 더블클릭합니다.
3. 끝! GitHub에 푸시되는 즉시 모든 유저가 다음 게임 실행 시 자동으로 최신 모드를 받게 됩니다.

> **참고:** GitHub에 올리지 않고 로컬 인덱스만 먼저 확인해 보고 싶으면 터미널에서 `node scripts/sync-mods.mjs`만 실행하면 됩니다.

---

## 3. 유저 설치 방법

### 방법 A: Prism Launcher (가장 편함 — 100% 원클릭)
1. [Prism Launcher](https://prismlauncher.org/) 설치 및 마인크래프트 계정 로그인
2. 상단 **[인스턴스 추가]** → **[Zip에서 가져오기]** 클릭
3. 관리자에게 받은 `CobblePack-PrismLauncher.zip` 파일 선택 후 확인
4. 완료! 이제 인스턴스를 실행할 때마다 자동으로 최신 모드가 적용됩니다.

### 방법 B: Modrinth App
1. [Modrinth App](https://modrinth.com/app) 설치 및 로그인
2. 새 인스턴스(**+**) → **Import from file(파일에서 가져오기)**로 `CobblePack-Modrinth.mrpack` 가져오기
3. 해당 인스턴스의 **설정(톱니바퀴)** → **Hooks (실행 훅)** 메뉴 이동
4. **Custom launch hooks**를 켜고 **Pre-launch** 칸에 `dist/유저_설치안내.txt`에 적힌 한 줄 명령어를 붙여넣기:
   ```text
   java -jar packwiz-installer-bootstrap.jar https://raw.githubusercontent.com/아이디/저장소/main/pack.toml
   ```
5. 완료! 이제 **Play**를 누를 때마다 게임 시작 전 자동으로 모드가 업데이트됩니다.

---

## 4. 추가 기능 & 팁

- **설정 파일(`config/`)이나 리소스팩(`resourcepacks/`)도 함께 자동 배포하고 싶다면?**
  - 이 프로젝트 폴더 안에 `config/` 또는 `resourcepacks/` 폴더를 만들고 원하는 파일을 넣은 뒤 `2_모드_업데이트_및_배포.bat`을 실행하면 함께 자동 동기화됩니다!
- **마인크래프트 서버(Dedicated Server)도 똑같이 자동 동기화하려면?**
  - 서버 폴더에 `tools/packwiz-installer-bootstrap.jar`를 복사해 두고 서버 시작 스크립트에 아래 한 줄을 추가하면 됩니다(`Iris`, `Sodium` 같은 클라이언트 전용 모드는 자동으로 제외됩니다!):
    ```bash
    java -jar packwiz-installer-bootstrap.jar -g -s server https://raw.githubusercontent.com/아이디/저장소/main/pack.toml
    ```
- **Modrinth App에서 `java`를 찾을 수 없다는 오류가 날 경우:**
  - Windows에 Java 21([Eclipse Temurin](https://adoptium.net/))을 설치하거나, Java를 자체 내장해 사용하는 **Prism Launcher**를 이용하세요.
- **GitHub 저장소를 Private(비공개)로 바꾸면 되나요?**
  - 아니요! `raw.githubusercontent.com`은 **Public 저장소**여야 유저들이 로그인/토큰 없이 자동 다운로드할 수 있습니다.
