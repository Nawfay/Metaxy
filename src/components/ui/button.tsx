import * as React from "react"
import { cn } from "@/lib/utils"

type Variant = "default" | "ghost" | "outline"
type Size = "default" | "sm" | "icon" | "icon-sm"

const variants: Record<Variant, string> = {
  default: "bg-primary text-primary-foreground hover:bg-primary/90",
  ghost: "text-muted-foreground hover:bg-accent hover:text-foreground",
  outline: "border bg-background hover:bg-accent text-foreground",
}

const sizes: Record<Size, string> = {
  default: "h-8 px-3 text-sm",
  sm: "h-7 px-2.5 text-xs",
  icon: "h-8 w-8",
  "icon-sm": "h-6 w-6",
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  size?: Size
  active?: boolean
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "ghost", size = "default", active, ...props }, ref) => (
    <button
      ref={ref}
      className={cn(
        "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors",
        "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40",
        "[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
        variants[variant],
        sizes[size],
        active && "bg-accent text-foreground",
        className,
      )}
      {...props}
    />
  ),
)
Button.displayName = "Button"
