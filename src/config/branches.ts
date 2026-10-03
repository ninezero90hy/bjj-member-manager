export type Branch = { id: string; slug: string; name: string }

// Add branches here, then rebuild. IDs must remain stable once data is stored.
export const branches: readonly Branch[] = [
  { id: 'rouge-suwon', slug: 'suwon', name: '수원점' },
  { id: 'rouge-gwangju', slug: 'gwangju', name: '광주점' },
  { id: '10thplanet-seongnam', slug: 'seongnam', name: '성남점' },
]

export function validateBranches(items: readonly Branch[]) {
  if (!items.length) throw new Error('최소 한 개의 지점을 설정해주세요.')
  const ids = new Set<string>()
  const slugs = new Set<string>()
  for (const branch of items) {
    if (!branch.id.trim() || !branch.name.trim() || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(branch.slug))
      throw new Error('지점 ID·이름과 영문 소문자 URL 이름을 확인해주세요.')
    if (ids.has(branch.id) || slugs.has(branch.slug))
      throw new Error('지점 ID와 URL 이름은 중복될 수 없습니다.')
    ids.add(branch.id)
    slugs.add(branch.slug)
  }
}

validateBranches(branches)
export const defaultBranch = branches[0]
export const findBranch = (slug: string | undefined) =>
  branches.find((branch) => branch.slug === slug)
