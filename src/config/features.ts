export const developmentTrackerUrl = 'https://github.com/ninezero90hy/bjj-member-manager/issues/1'

export const featureGroups = [
  {
    id: 'database',
    title: '가상 데이터 조회·캐시',
    description: '비공개 저장소의 지점별 JSON을 서버 시작 시 읽어 캐싱합니다.',
    preview: [
      'Octokit으로 비공개 데이터 저장소 읽기',
      '한 커밋의 JSON 검증·서버 메모리 캐시',
      '지점별 회원·상품 API 조회',
      '서버에서 키오스크 응답 최소화',
    ],
    planned: [
      'Cloudflare D1 영구 저장으로 전환',
      'Workers API·무료 한도 검증',
      '회원·회원권·출석 쓰기',
      '운영용 관리자·기기 인증',
    ],
  },
  {
    id: 'branches',
    title: '지점별 관리',
    description: '설정 파일의 지점을 선택하고 해당 지점의 데이터를 확인합니다.',
    preview: [
      '설정 파일로 지점 추가',
      '관리자 지점 전환·지점별 가상 회원 분리',
      '지점별 키오스크 URL',
    ],
    planned: [
      '관리자별 허용 지점의 서버 권한 검증',
      '지점별 회원·회원권·출석·상품 영구 저장',
      '기기와 지점 연결 검증',
    ],
  },
  {
    id: 'members',
    title: '회원 관리',
    description: '회원 정보와 이용 상태를 한곳에서 확인합니다.',
    preview: ['이름·전화번호 검색', '이용 중·만료·휴회 필터', '가상 회원 상세 조회'],
    planned: ['회원 등록·정보 수정', '탈퇴 처리와 이력 보존', '벨트·스트라이프 관리'],
  },
  {
    id: 'memberships',
    title: '회원권 등록·연장',
    description: '기간과 연장 이력을 정확하게 관리합니다.',
    preview: [
      '30일·90일 상품 예시',
      '종료일 포함 기간 계산',
      '유효 회원권 종료 다음 날부터 연장 계산',
    ],
    planned: [
      '달력 개월 수·월말·윤년 기간 계산',
      '현재·예정 계약의 마지막 종료일 확인',
      '회원권 등록·연장 저장',
      '수기 결제 금액·수단 기록',
      '휴회 승인·기간 반영',
      '변경 전후 값과 처리 관리자 기록',
    ],
  },
  {
    id: 'kiosk',
    title: '태블릿 출석·회원권 조회',
    description: '휴대폰 뒤 4자리로 회원권을 확인합니다.',
    preview: [
      '큰 숫자 키패드',
      '뒤 4자리 중복 회원 선택',
      '회원권 상태·만료일 조회',
      '조회 후 5초 자동 초기화',
    ],
    planned: [
      '출석 저장·하루 1회 중복 방지',
      '등록 기기 인증·조회 횟수 제한',
      '서버 시간·회원권 검증',
      '통신 실패·재시도 처리',
    ],
  },
  {
    id: 'attendance',
    title: '출석 기록',
    description: '날짜별·회원별 수련 기록을 확인합니다.',
    preview: ['조회 화면과 빈 상태'],
    planned: ['날짜별·회원별 출석 조회', '관리자 수동 출석·정정', '오늘 출석 집계'],
  },
  {
    id: 'settings',
    title: '도장 설정·운영',
    description: '상품과 출석 기기를 관리합니다.',
    preview: ['기본 회원권 상품 목록'],
    planned: [
      'Google 관리자 로그인·지점 권한',
      '상품 추가·가격 수정',
      '태블릿 등록·해제',
      '백업·복구와 데이터 내보내기',
    ],
  },
] as const

export const laterFeatures = [
  '승급 이력',
  '횟수형 회원권',
  '수업 예약',
  'PT·개인 레슨',
  '자동 문자',
  '구글 시트 연동',
]
