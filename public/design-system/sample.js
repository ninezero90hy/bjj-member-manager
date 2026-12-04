const themeButton = document.querySelector('#theme-toggle')
themeButton.addEventListener('click', () => {
  const dark = document.documentElement.dataset.theme !== 'dark'
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  themeButton.setAttribute('aria-pressed', String(dark))
  themeButton.textContent = dark ? '밝은 테마' : '어두운 테마'
})
const searchInput = document.querySelector('#member-search')
searchInput.addEventListener('input', () => {
  const rows = document.querySelectorAll('#member-table tbody tr')
  const query = searchInput.value.trim()
  let visible = 0
  rows.forEach((row) => {
    row.hidden = !row.textContent.includes(query)
    if (!row.hidden) visible += 1
  })
  document.querySelector('#search-empty').hidden = visible !== 0
})
const DIGIT_LIMIT = 4
const digits = []
const keys = document.querySelectorAll('[data-digit]')
const submit = document.querySelector('#demo-submit')
const clear = document.querySelector('#digits-clear')
const back = document.querySelector('#digits-back')
let lastDigit = null
const render = () => {
  document.querySelectorAll('#demo-digits span').forEach((slot, index) => {
    slot.textContent = digits[index] ?? '—'
    slot.classList.toggle('filled', index < digits.length)
  })
  clear.disabled = digits.length === 0
  back.disabled = digits.length === 0
  submit.disabled = digits.length !== DIGIT_LIMIT
  keys.forEach((key) => {
    key.disabled = digits.length === DIGIT_LIMIT
    key.dataset.last = String(key.dataset.digit === lastDigit)
  })
}
keys.forEach((key) => {
  key.addEventListener('click', () => {
    if (digits.length >= DIGIT_LIMIT) return
    digits.push(key.dataset.digit)
    lastDigit = key.dataset.digit
    render()
  })
})
clear.addEventListener('click', () => {
  digits.length = 0
  lastDigit = null
  render()
})
back.addEventListener('click', () => {
  digits.pop()
  lastDigit = null
  render()
})
submit.addEventListener('click', () => {
  document.querySelector('#demo-message').textContent =
    '디자인 미리보기입니다. 조회와 저장은 실행하지 않았습니다.'
})
render()
