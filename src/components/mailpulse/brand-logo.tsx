import { cn } from '@/lib/utils'

// One fixed geometry for every place the brand appears. The icon has explicit
// width/height attributes and inline dimensions so it can never flash at the
// SVG's intrinsic 280×219 size before CSS loads, and flex/font swaps cannot
// shrink or expand either half of the lockup.
const BRAND_SIZES = {
  sm: {
    iconWidth: 41,
    iconHeight: 32,
    wordmarkSize: 18,
    wordmarkWidth: 92,
    gap: 6,
  },
  md: {
    iconWidth: 51,
    iconHeight: 40,
    wordmarkSize: 22,
    wordmarkWidth: 112,
    gap: 8,
  },
} as const

type BrandLogoProps = {
  size?: keyof typeof BRAND_SIZES
  as?: 'h1' | 'div' | 'span'
  className?: string
}

export function BrandLogo({ size = 'md', as: Tag = 'span', className }: BrandLogoProps) {
  const s = BRAND_SIZES[size]

  return (
    <Tag
      className={cn('inline-flex shrink-0 select-none items-center', className)}
      style={{ gap: s.gap, lineHeight: 1 }}
    >
      <img
        src="/logo.svg"
        alt=""
        width={s.iconWidth}
        height={s.iconHeight}
        loading="eager"
        decoding="async"
        draggable={false}
        className="block shrink-0 object-contain"
        style={{
          width: s.iconWidth,
          height: s.iconHeight,
          minWidth: s.iconWidth,
          minHeight: s.iconHeight,
        }}
      />
      <span
        className="mailpulse-logo block shrink-0 whitespace-nowrap font-normal"
        style={{
          width: s.wordmarkWidth,
          fontSize: s.wordmarkSize,
          lineHeight: `${s.wordmarkSize}px`,
          letterSpacing: 0,
        }}
      >
        MailPulse.
      </span>
    </Tag>
  )
}
