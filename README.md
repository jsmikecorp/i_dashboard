# 전기차충전기 현장조사 대시보드

Google 스프레드시트(`20261130_전기차충전기_현장조사_DB` / `단지` 탭)와 영업본부 소속 정보(`영업본부 (2)`)를 결합하여, **팀장님이 팀별·직원별 일자 등록 현황을 그래프로 한눈에 보고 직원을 클릭해 다녀온 아파트를 바로 확인할 수 있는** 웹 대시보드입니다.

- **라이브 대시보드 (GitHub Pages)**: https://jsmikecorp.github.io/i_dashboard/

## 주요 기능

- **팀(소속) 선택 칩**: 팀을 선택하면 해당 팀의 등록 실적·참여율·미등록 팀원까지 즉시 확인
- **일자별 등록 추이 + `직원 × 일자` 활동 히트맵**: 언제, 누가 몇 건을 등록했는지 한눈에 파악
- **직원별 그래픽 카드 → 클릭 시 다녀온 아파트 조회**: 직원을 클릭하면 해당 직원의 일자별 미니 막대 그래프와 방문 아파트(조사일자·주소·세대수·교체계획·Google Drive 사진 폴더 링크) 표시
- **개인정보 보호**: 원본 엑셀의 전화번호·이메일은 저장소에 포함하지 않으며, 비개인정보 소속·이름 매핑(`data/employee-departments.json`)만 분리 저장

## 매일 오전 08:00 정각(KST) 자동 갱신 활성화 (GitHub Actions)

`.github/workflows/daily-refresh.yml`이 매일 `0 23 * * *` (UTC 23:00 = **매일 오전 08:00 KST**)에 실행되도록 이미 설정되어 있습니다.

원본 Google 스프레드시트가 비공개이므로, 자동 갱신이 동작하려면 아래 2단계만 1회 설정해 주세요.

1. **Google 서비스 계정 키 발급 & 시트 공유**
   - Google Cloud Console에서 서비스 계정을 생성하고 JSON 키를 다운로드합니다.
   - Google 스프레드시트(`20261130_전기차충전기_현장조사_DB`)의 **공유** 버튼에서 해당 서비스 계정 이메일(`...@...iam.gserviceaccount.com`)을 **뷰어(Viewer)**로 추가합니다.
2. **GitHub Repository Secret 등록**
   - 저장소 `Settings → Secrets and variables → Actions → New repository secret`에서 아래 이름으로 JSON 파일 전체 내용을 등록합니다:
     - Name: `GOOGLE_SERVICE_ACCOUNT_JSON`
     - Value: 다운로드한 서비스 계정 JSON 전체 내용
   - *(또는 시트를 링크 공개로 사용하는 경우 `GOOGLE_SHEET_CSV_URL` 시크릿을 등록해도 됩니다.)*

등록 후 `Actions → Daily 08:00 KST Survey Dashboard Refresh → Run workflow`로 즉시 수동 테스트할 수 있으며, 이후 매일 오전 8시(KST)마다 자동으로 최신 시트 데이터가 반영됩니다.

## 사내 서버 / Docker 상시 실행 (초 단위 08:00:00 KST 정각 갱신)

```bash
python3 sync_data.py
python3 server.py
```

`server.py`는 외부 패키지 없이 Python 3.12 표준 라이브러리만으로 실행되며, 매일 정확히 `08:00:00 Asia/Seoul` 정각에 자동 갱신합니다.
