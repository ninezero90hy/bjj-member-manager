const themeButton = document.querySelector('#theme-toggle')
themeButton?.addEventListener('click', () => {
  const dark = document.documentElement.dataset.matTheme !== 'dark'
  document.documentElement.dataset.matTheme = dark ? 'dark' : 'light'
  themeButton.setAttribute('aria-pressed', String(dark))
  themeButton.textContent = dark ? '밝은 테마' : '어두운 테마'
})
const searchInput = document.querySelector('#member-search')
searchInput?.addEventListener('input', () => {
  const rows = document.querySelectorAll('#member-table tbody tr')
  const query = searchInput.value.trim()
  let visible = 0
  rows.forEach((row) => {
    row.hidden = !row.textContent.includes(query)
    if (!row.hidden) visible += 1
  })
  document.querySelector('#search-empty').hidden = visible !== 0
})
const digits = []
const showDigits = () => {
  document.querySelector('#demo-digits').textContent = Array.from(
    { length: 4 },
    (_, index) => digits[index] ?? '―',
  ).join(' ')
}
document.querySelectorAll('[data-digit]').forEach((button) => {
  button.addEventListener('click', () => {
    if (digits.length >= 4) return
    digits.push(button.dataset.digit)
    showDigits()
  })
})
document.querySelector('#digits-clear')?.addEventListener('click', () => {
  digits.length = 0
  showDigits()
})
document.querySelector('#digits-back')?.addEventListener('click', () => {
  digits.pop()
  showDigits()
})
document.querySelectorAll('[data-demo-action]').forEach((button) => {
  button.addEventListener('click', () => {
    document.querySelector('#demo-message').textContent =
      '디자인 미리보기입니다. 회원 등록·조회·출석·저장은 실행하지 않았습니다.'
  })
})
