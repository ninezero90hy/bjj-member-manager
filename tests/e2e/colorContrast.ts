/** 불투명 배경 위 RGB/RGBA 글자를 합성한 실제 대비를 계산한다. */
export function contrastRatio(foreground: string, background: string): number {
  const luminance = (color: string, backingColor?: string) => {
    const channels = color.match(/[\d.]+/g)?.map(Number)
    if (!channels || channels.length < 3) throw new Error('색상 관측 실패')
    const backingChannels = backingColor?.match(/[\d.]+/g)?.map(Number)
    if (backingColor && (!backingChannels || backingChannels.length < 3))
      throw new Error('배경 색상 관측 실패')
    const opacity = channels[3] ?? 1
    const linear = channels.slice(0, 3).map((channel, index) => {
      const backingChannel = backingChannels?.[index] ?? channel
      const value = (channel * opacity + backingChannel * (1 - opacity)) / 255
      if (value <= 0.04045) return value / 12.92
      return ((value + 0.055) / 1.055) ** 2.4
    })
    return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
  }
  const first = luminance(foreground, background)
  const second = luminance(background)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}
