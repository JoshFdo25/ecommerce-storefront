"use client"

import * as React from "react"
import { Slider as SliderPrimitive } from "@base-ui/react/slider"
import { cn } from "cn"

export interface SliderProps extends SliderPrimitive.Root.Props<number[]> {
  className?: string;
}

export function Slider({
  className,
  value,
  defaultValue = [0, 1000],
  min = 0,
  max = 1000,
  step = 5,
  minStepsBetweenValues = 0,
  thumbCollisionBehavior = "none",
  onValueChange,
  onValueCommitted,
  disabled,
  ...props
}: SliderProps) {
  const currentValues = Array.isArray(value)
    ? value
    : Array.isArray(defaultValue)
      ? defaultValue
      : [min, max];

  return (
    <SliderPrimitive.Root
      value={value}
      defaultValue={defaultValue}
      min={min}
      max={max}
      step={step}
      minStepsBetweenValues={minStepsBetweenValues}
      thumbCollisionBehavior={thumbCollisionBehavior}
      onValueChange={onValueChange}
      onValueCommitted={onValueCommitted}
      disabled={disabled}
      className={cn("relative flex w-full touch-none select-none items-center py-2", className)}
      {...props}
    >
      <SliderPrimitive.Control className="relative flex w-full items-center cursor-pointer">
        <SliderPrimitive.Track className="relative h-2 w-full grow overflow-hidden rounded-full bg-muted">
          <SliderPrimitive.Indicator className="absolute h-full bg-primary rounded-full" />
        </SliderPrimitive.Track>
        {currentValues.map((_, i) => (
          <SliderPrimitive.Thumb
            key={i}
            index={i}
            className="block h-4 w-4 rounded-full border-2 border-primary bg-background shadow-md transition-transform hover:scale-115 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 cursor-grab active:cursor-grabbing"
          />
        ))}
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}
