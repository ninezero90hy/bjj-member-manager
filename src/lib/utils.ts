import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

const twMerge = extendTailwindMerge({ prefix: 'tw' })

/** 조건부 클래스를 결합하고 tw 접두사 유틸리티 충돌을 병합할 때 사용한다. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
