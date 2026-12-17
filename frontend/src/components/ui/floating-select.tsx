import * as React from "react"
import { ChevronDown } from "lucide-react"
import { cn } from "@/lib/utils"
import { Label } from "@/components/ui/label"

export interface FloatingSelectProps
  extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label: string
}

const FloatingSelect = React.forwardRef<HTMLSelectElement, FloatingSelectProps>(
  ({ className, label, id, children, ...props }, ref) => {
    return (
      <div className="relative w-full">
        <select
          id={id}
          ref={ref}
          className={cn(
            "peer block h-12 w-full min-w-0 appearance-none truncate rounded-lg border border-input bg-background px-3 pr-9 py-2 text-sm transition-colors outline-none",
            "focus:outline-none focus:ring-2 focus:ring-ring focus:border-ring",
            "focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
            "disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50",
            "dark:bg-input/30 dark:disabled:bg-input/80",
            className
          )}
          {...props}
        >
          {children}
        </select>
        <Label
          htmlFor={id}
          className={cn(
            "pointer-events-none absolute left-2 top-0 z-10 origin-[0] -translate-y-1/2 scale-75 transform bg-background px-1 text-sm text-muted-foreground duration-200",
            "peer-focus:text-primary"
          )}
        >
          {label}
        </Label>
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        />
      </div>
    )
  }
)
FloatingSelect.displayName = "FloatingSelect"

export { FloatingSelect }
