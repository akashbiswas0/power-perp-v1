import { Slider as SliderPrimitive } from "@base-ui/react/slider"
import { cn } from "cn"

/** The thumb's diameter (size-3). */
const THUMB_PX = 12

/**
 * Where `value` sits along the track, as a CSS length from its left edge. With thumbAlignment
 * "edge" the thumb stays inside the track, so its center runs from THUMB_PX / 2 to 100% − THUMB_PX / 2.
 */
export function sliderOffset(value: number, min: number, max: number): string {
  const p = max > min ? (value - min) / (max - min) : 0
  return `calc(${THUMB_PX / 2}px + ${p} * (100% - ${THUMB_PX}px))`
}

function Slider({
  className,
  defaultValue,
  value,
  min = 0,
  max = 100,
  thumbLabel,
  valueText,
  marks,
  ...props
}: SliderPrimitive.Root.Props & {
  /** Accessible name for the thumb(s). */
  thumbLabel?: string
  /** Screen-reader text for the current value, e.g. "3.0x leverage". */
  valueText?: (value: number) => string
  /** Values to mark with a dot on the track (decorative: label them next to the slider). */
  marks?: number[]
}) {
  const _values = Array.isArray(value)
    ? value
    : Array.isArray(defaultValue)
      ? defaultValue
      : [min, max]

  return (
    <SliderPrimitive.Root
      className={cn("data-horizontal:w-full data-vertical:h-full", className)}
      data-slot="slider"
      defaultValue={defaultValue}
      value={value}
      min={min}
      max={max}
      thumbAlignment="edge"
      {...props}
    >
      <SliderPrimitive.Control className="relative flex w-full touch-none items-center select-none data-disabled:opacity-50 data-vertical:h-full data-vertical:min-h-40 data-vertical:w-auto data-vertical:flex-col">
        <SliderPrimitive.Track
          data-slot="slider-track"
          className="relative grow overflow-hidden rounded-full bg-muted select-none data-horizontal:h-1 data-horizontal:w-full data-vertical:h-full data-vertical:w-1"
        >
          <SliderPrimitive.Indicator
            data-slot="slider-range"
            className="bg-primary select-none data-horizontal:h-full data-vertical:w-full"
          />
        </SliderPrimitive.Track>
        {marks?.map((mark) => (
          <span
            key={mark}
            aria-hidden="true"
            className={cn(
              "pointer-events-none absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full",
              mark <= _values[0] ? "bg-primary" : "bg-muted-foreground/60"
            )}
            style={{ left: sliderOffset(mark, min, max) }}
          />
        ))}
        {Array.from({ length: _values.length }, (_, index) => (
          <SliderPrimitive.Thumb
            data-slot="slider-thumb"
            key={index}
            getAriaLabel={thumbLabel ? () => thumbLabel : undefined}
            getAriaValueText={valueText ? (_formatted, value) => valueText(value) : undefined}
            className="relative block size-3 shrink-0 rounded-full border border-ring bg-white ring-ring/50 transition-[color,box-shadow] select-none after:absolute after:-inset-2 hover:ring-3 focus-visible:ring-3 focus-visible:outline-hidden active:ring-3 disabled:pointer-events-none disabled:opacity-50"
          />
        ))}
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  )
}

export { Slider }
