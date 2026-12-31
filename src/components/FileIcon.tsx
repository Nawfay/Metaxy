import {
  BookOpen,
  Box,
  Braces,
  Database,
  File,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  GitBranch,
  Hash,
  Image,
  Lock,
  Music,
  SlidersHorizontal,
  Terminal,
} from "lucide-react"
import { basename, cn } from "@/lib/utils"

/**
 * Lowkey, desaturated palette tuned to Metaxy's monochrome Aporia aesthetic.
 * Every class is a static literal so Tailwind JIT emits both light & dark tokens.
 */
const TONE = {
  go: "text-[#3c8399]/85 dark:text-[#6ab3c9]/80",
  ts: "text-[#3f6f9f]/85 dark:text-[#6f9ed1]/80",
  react: "text-[#358294]/85 dark:text-[#6bb8c9]/80",
  js: "text-[#9c7d2d]/85 dark:text-[#cdb063]/80",
  pyBlue: "text-[#466f96]/85 dark:text-[#74a0c9]/80",
  pyGold: "text-[#a68332]/85 dark:text-[#d1b264]/80",
  rust: "text-[#9e553b]/85 dark:text-[#cc8368]/80",
  c: "text-[#526596]/85 dark:text-[#8499cc]/80",
  cs: "text-[#685a94]/85 dark:text-[#9c8ec7]/80",
  swift: "text-[#ad5c45]/85 dark:text-[#d48972]/80",
  vue: "text-[#3f8266]/85 dark:text-[#6eb394]/80",
  svelte: "text-[#b05c3c]/85 dark:text-[#d6896b]/80",
  astro: "text-[#9c5442]/85 dark:text-[#cc816e]/80",
  ruby: "text-[#9e4959]/85 dark:text-[#c97988]/80",
  kotlin: "text-[#735c9c]/85 dark:text-[#a68fd1]/80",
  zig: "text-[#a67632]/85 dark:text-[#cf9f5d]/80",
  calx: "text-[#6b655c]/75 dark:text-[#a8a196]/72",
  java: "text-[#9c5a44]/85 dark:text-[#c98771]/80",
  lua: "text-[#4a5c96]/85 dark:text-[#7e91cc]/80",
  godot: "text-[#4a7ba3]/85 dark:text-[#78a8cf]/80",
  godotScene: "text-[#42808f]/85 dark:text-[#70aebd]/80",
  godotRes: "text-[#4c8070]/85 dark:text-[#7ab09f]/80",
  shader: "text-[#6f5e9e]/85 dark:text-[#a291d1]/80",
  php: "text-[#63618c]/85 dark:text-[#9693bd]/80",
  r: "text-[#4b6b8f]/85 dark:text-[#7fa0c4]/80",
  md: "text-[#59687a]/85 dark:text-[#8f9eb0]/80",
  html: "text-[#a35b43]/85 dark:text-[#cc8770]/80",
  css: "text-[#536c9c]/85 dark:text-[#84a0cf]/80",
  json: "text-[#967d47]/85 dark:text-[#bfa873]/80",
  config: "text-[#726587]/85 dark:text-[#a396b8]/80",
  shell: "text-[#4b7a5e]/85 dark:text-[#7eb091]/80",
  sql: "text-[#3f7a7d]/85 dark:text-[#71aeb0]/80",
  docker: "text-[#427896]/85 dark:text-[#74abca]/80",
  git: "text-[#a3583c]/85 dark:text-[#cc8266]/80",
  image: "text-[#776296]/85 dark:text-[#ab96c9]/80",
  data: "text-[#4c785c]/80 dark:text-[#7ca88c]/75",
  pdf: "text-[#965353]/80 dark:text-[#bf7d7d]/75",
  doc: "text-muted-foreground/80",
  lock: "text-muted-foreground/65",
  neutral: "text-muted-foreground/75",
} as const

type IconProps = { className?: string }

const svgBase = "h-3.5 w-3.5 shrink-0"

/** Minimalist Go gopher silhouette in muted gopher-blue. */
function GoMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.go, className)} aria-hidden="true">
      <path
        d="M5.4 4.3A1.65 1.65 0 1 0 3.1 6.4V9.6C3.1 12.1 5.1 13.7 8 13.7C10.9 13.7 12.9 12.1 12.9 9.6V6.4A1.65 1.65 0 1 0 10.6 4.3C9.8 3.9 8.9 3.7 8 3.7C7.1 3.7 6.2 3.9 5.4 4.3Z"
        fill="currentColor"
        fillOpacity="0.1"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <circle cx="6.15" cy="7.45" r="1.4" stroke="currentColor" strokeWidth="1" />
      <circle cx="9.85" cy="7.45" r="1.4" stroke="currentColor" strokeWidth="1" />
      <circle cx="6.4" cy="7.55" r="0.6" fill="currentColor" />
      <circle cx="9.6" cy="7.55" r="0.6" fill="currentColor" />
      <ellipse cx="8" cy="10.2" rx="1.15" ry="0.68" fill="currentColor" />
      <path
        d="M7.15 10.95V12C7.15 12.2 7.35 12.3 7.6 12.3H8.4C8.65 12.3 8.85 12.2 8.85 12V10.95M8 10.95V12.25"
        stroke="currentColor"
        strokeWidth="0.9"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Clean rounded TS mark using crisp vector letterforms. */
function TypeScriptMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.ts, className)} aria-hidden="true">
      <rect
        x="1.75"
        y="1.75"
        width="12.5"
        height="12.5"
        rx="2.2"
        fill="currentColor"
        fillOpacity="0.07"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d="M4.6 7.8H8.2M6.4 7.8V11.85"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M12.1 8.4C11.9 7.95 11.4 7.75 10.8 7.75C10.05 7.75 9.55 8.12 9.55 8.7C9.55 9.32 10.1 9.55 10.85 9.7C11.65 9.85 12.2 10.12 12.2 10.8C12.2 11.45 11.6 11.85 10.8 11.85C10.1 11.85 9.55 11.6 9.35 11.15"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Clean rounded JS mark using crisp vector letterforms. */
function JavaScriptMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.js, className)} aria-hidden="true">
      <rect
        x="1.75"
        y="1.75"
        width="12.5"
        height="12.5"
        rx="2.2"
        fill="currentColor"
        fillOpacity="0.07"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d="M7.55 7.8V10.6C7.55 11.35 7.08 11.85 6.3 11.85C5.7 11.85 5.25 11.55 5.05 11.08"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
      <path
        d="M12.15 8.4C11.95 7.95 11.45 7.75 10.85 7.75C10.1 7.75 9.6 8.12 9.6 8.7C9.6 9.32 10.15 9.55 10.9 9.7C11.7 9.85 12.25 10.12 12.25 10.8C12.25 11.45 11.65 11.85 10.85 11.85C10.15 11.85 9.6 11.6 9.4 11.15"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Minimalist 3-orbit React atom. */
function ReactMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.react, className)} aria-hidden="true">
      <circle cx="8" cy="8" r="1.25" fill="currentColor" />
      <ellipse cx="8" cy="8" rx="6.2" ry="2.35" stroke="currentColor" strokeWidth="1.15" strokeOpacity="0.9" />
      <ellipse
        cx="8"
        cy="8"
        rx="6.2"
        ry="2.35"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeOpacity="0.9"
        transform="rotate(60 8 8)"
      />
      <ellipse
        cx="8"
        cy="8"
        rx="6.2"
        ry="2.35"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeOpacity="0.9"
        transform="rotate(120 8 8)"
      />
    </svg>
  )
}

/** Subtle dual-tone interlocking Python snakes. */
function PythonMark({ className }: IconProps) {
  const snakePath =
    "M8.1 1.9H6.2C5.25 1.9 4.75 2.55 4.75 3.4V4.75H8.55V5.4H3.65C2.65 5.4 2.0 6.2 2.0 7.75C2.0 9.35 2.65 10.05 3.65 10.05H4.75V8.75C4.75 7.65 5.5 7.0 6.65 7.0H9.6C10.55 7.0 11.2 6.35 11.2 5.4V3.4C11.2 2.45 10.35 1.9 8.1 1.9Z"
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, className)} aria-hidden="true">
      <g className={TONE.pyBlue}>
        <path
          d={snakePath}
          fill="currentColor"
          fillOpacity="0.14"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinejoin="round"
        />
        <circle cx="6.45" cy="3.35" r="0.6" fill="currentColor" />
      </g>
      <g className={TONE.pyGold} transform="rotate(180 8 8)">
        <path
          d={snakePath}
          fill="currentColor"
          fillOpacity="0.14"
          stroke="currentColor"
          strokeWidth="1.1"
          strokeLinejoin="round"
        />
        <circle cx="6.45" cy="3.35" r="0.6" fill="currentColor" />
      </g>
    </svg>
  )
}

/** Crisp 8-tooth Rust gear framing a minimal R mark. */
function RustMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.rust, className)} aria-hidden="true">
      <path
        d="M7.15 1.5H8.85L9.15 2.95C9.6 3.07 10.02 3.25 10.42 3.48L11.66 2.67L12.86 3.87L12.05 5.11C12.28 5.51 12.46 5.93 12.58 6.38L14.03 6.68V8.38L12.58 8.68C12.46 9.13 12.28 9.55 12.05 9.95L12.86 11.19L11.66 12.39L10.42 11.58C10.02 11.81 9.6 11.99 9.15 12.11L8.85 13.56H7.15L6.85 12.11C6.4 11.99 5.98 11.81 5.58 11.58L4.34 12.39L3.14 11.19L3.95 9.95C3.72 9.55 3.54 9.13 3.42 8.68L1.97 8.38V6.68L3.42 6.38C3.54 5.93 3.72 5.51 3.95 5.11L3.14 3.87L4.34 2.67L5.58 3.48C5.98 3.25 6.4 3.07 6.85 2.95L7.15 1.5Z"
        transform="translate(0 0.47)"
        fill="currentColor"
        fillOpacity="0.08"
        stroke="currentColor"
        strokeWidth="1.12"
        strokeLinejoin="round"
      />
      <path
        d="M6.6 10.2V5.8H8.3C9.1 5.8 9.6 6.2 9.6 6.95C9.6 7.7 9.1 8.1 8.3 8.1H6.6M8.1 8.1L9.65 10.2"
        stroke="currentColor"
        strokeWidth="1.18"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Hex-framed C family marks (C / C++ / C#). */
function CMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.c, className)} aria-hidden="true">
      <path
        d="M8 1.6L13.5 4.8V11.2L8 14.4L2.5 11.2V4.8Z"
        fill="currentColor"
        fillOpacity="0.07"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M9.95 6.15A2.55 2.55 0 1 0 9.95 9.85"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  )
}

function CppMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.c, className)} aria-hidden="true">
      <path
        d="M8 1.6L13.5 4.8V11.2L8 14.4L2.5 11.2V4.8Z"
        fill="currentColor"
        fillOpacity="0.07"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M7.3 6.2A2.25 2.25 0 1 0 7.3 9.8"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
      <path
        d="M9.05 7.1V8.9M8.15 8H9.95M11.4 7.1V8.9M10.5 8H12.3"
        stroke="currentColor"
        strokeWidth="0.95"
        strokeLinecap="round"
      />
    </svg>
  )
}

function CSharpMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.cs, className)} aria-hidden="true">
      <path
        d="M8 1.6L13.5 4.8V11.2L8 14.4L2.5 11.2V4.8Z"
        fill="currentColor"
        fillOpacity="0.07"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M7.7 6.2A2.25 2.25 0 1 0 7.7 9.8"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
      <path
        d="M9.6 6.4L9.1 9.6M11.1 6.4L10.6 9.6M8.6 7.4H11.6M8.45 8.6H11.45"
        stroke="currentColor"
        strokeWidth="0.88"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Sleek Swift bird wing mark. */
function SwiftMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.swift, className)} aria-hidden="true">
      <path
        d="M2.2 10.8C4.7 12.8 8.5 13.3 11.5 11.6C12.35 12 13.05 12.65 13.5 13.3C13.7 11.5 13.1 9.8 12.1 8.6C13 6.65 12.7 4.1 11.4 2.4C11.8 4.45 11 6.5 9.7 7.75C8.2 6.15 6.45 4.5 5.1 3.3C6.1 4.9 7.15 6.55 8.2 8C6.45 6.75 4.5 5.2 3.15 4.05C4.2 5.9 5.9 7.75 7.65 9.35C5.7 9.35 3.85 8.7 2.45 7.7C3.3 9.15 4.65 10.45 6.5 11C5.05 11.2 3.5 11.1 2.2 10.8Z"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="1.05"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Minimalist Vue dual-chevron V. */
function VueMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.vue, className)} aria-hidden="true">
      <path
        d="M1.9 3.1L8 13.6L14.1 3.1"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M4.75 3.1L8 8.75L11.25 3.1"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeOpacity="0.72"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Minimalist Astro A-rocket silhouette with subtle flame curl. */
function AstroMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.astro, className)} aria-hidden="true">
      <path
        d="M5.7 2.4H10.3L12.7 11.4L9.9 10.2L8.9 5.9H7.1L6.1 10.2L3.3 11.4L5.7 2.4Z"
        fill="currentColor"
        fillOpacity="0.1"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      <path
        d="M6.4 11.6C6.7 12.9 7.6 13.7 8.8 13.9C8.2 13.1 8.4 12.3 9.2 11.9"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Minimalist tilted S-ribbon for Svelte. */
function SvelteMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.svelte, className)} aria-hidden="true">
      <path
        d="M11.6 3.1C10.55 1.85 8.65 1.65 7.25 2.6L4.35 4.6C3.05 5.5 2.7 7.25 3.55 8.55C3.9 9.1 4.4 9.5 4.95 9.75M4.4 12.9C5.45 14.15 7.35 14.35 8.75 13.4L11.65 11.4C12.95 10.5 13.3 8.75 12.45 7.45C12.1 6.9 11.6 6.5 11.05 6.25"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
      <path
        d="M5.15 6.75L8.25 4.6C8.85 4.2 9.65 4.3 10.05 4.85M10.85 9.25L7.75 11.4C7.15 11.8 6.35 11.7 5.95 11.15"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeOpacity="0.8"
      />
      <path
        d="M5.15 6.75C4.8 7.5 5.15 8.45 6.05 8.7L9.95 7.3C10.85 7.55 11.2 8.5 10.85 9.25"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Faceted Ruby gem diamond. */
function RubyMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.ruby, className)} aria-hidden="true">
      <path
        d="M4.6 2.8H11.4L14.2 6.5L8 13.6L1.8 6.5L4.6 2.8Z"
        fill="currentColor"
        fillOpacity="0.09"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M1.8 6.5H14.2M5.6 6.5L8 13.6L10.4 6.5M4.6 2.8L5.6 6.5L8 2.8L10.4 6.5L11.4 2.8"
        stroke="currentColor"
        strokeWidth="0.95"
        strokeOpacity="0.65"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Geometric Kotlin K-fold square. */
function KotlinMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.kotlin, className)} aria-hidden="true">
      <path
        d="M2.5 2.5H13.5L8 8L13.5 13.5H2.5V2.5Z"
        fill="currentColor"
        fillOpacity="0.1"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M2.5 13.5L8 8M2.5 8L8 2.5"
        stroke="currentColor"
        strokeWidth="1.05"
        strokeOpacity="0.65"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Iconic open-gap Zig Z-bolt. */
function ZigMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.zig, className)} aria-hidden="true">
      <path
        d="M11.6 3.1L4.4 12.9"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <path
        d="M2.2 5.3H9.6M2.2 5.3V10.7H3.9"
        stroke="currentColor"
        strokeWidth="1.28"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M13.8 10.7H6.4M13.8 10.7V5.3H12.1"
        stroke="currentColor"
        strokeWidth="1.28"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Official Calx C-x monogram mark (ellipog/calx assets/logo/calx-mark.svg). */
function CalxMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 128 128" fill="none" className={cn(svgBase, TONE.calx, className)} aria-hidden="true">
      <path
        fill="currentColor"
        d="M78.142 49.858 L69.657 41.373 A32 32 0 1 0 69.657 86.627 L110.627 45.657 A8 8 0 0 0 99.314 34.343 L58.343 75.314 A16 16 0 1 1 58.343 52.686 L66.828 61.172 Z M95.113 66.828 L110.627 82.343 A8 8 0 0 1 99.314 93.657 L83.799 78.142 Z"
      />
    </svg>
  )
}

/** Minimalist Java coffee cup with gentle steam. */
function JavaMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.java, className)} aria-hidden="true">
      <path
        d="M3.3 7.3H10.5V10.1C10.5 11.65 9.25 12.8 7.7 12.8H6.1C4.55 12.8 3.3 11.65 3.3 10.1V7.3Z"
        fill="currentColor"
        fillOpacity="0.09"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M10.5 8.1H11.6C12.4 8.1 13.05 8.72 13.05 9.5C13.05 10.28 12.4 10.9 11.6 10.9H10.5"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinecap="round"
      />
      <path d="M2.7 14.1H11.1" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" />
      <path
        d="M5.6 5.4C5.6 4.4 6.65 4.2 6.65 3.2M8.1 5.4C8.1 4.4 9.15 4.2 9.15 3.2"
        stroke="currentColor"
        strokeWidth="1.05"
        strokeOpacity="0.72"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Minimalist Lua planet & orbiting moon. */
function LuaMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.lua, className)} aria-hidden="true">
      <circle
        cx="8"
        cy="8"
        r="6.05"
        stroke="currentColor"
        strokeWidth="1"
        strokeOpacity="0.4"
        strokeDasharray="1.8 1.8"
      />
      <circle
        cx="7.5"
        cy="8.5"
        r="3.95"
        fill="currentColor"
        fillOpacity="0.1"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <circle cx="9.1" cy="6.9" r="0.88" fill="currentColor" />
      <circle cx="12.55" cy="3.45" r="1.2" fill="currentColor" />
    </svg>
  )
}

/** Minimalist PHP oval pill. */
function PhpMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.php, className)} aria-hidden="true">
      <ellipse
        cx="8"
        cy="8"
        rx="6.6"
        ry="4.2"
        fill="currentColor"
        fillOpacity="0.08"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path
        d="M3.9 10.1V6.85H5.05C5.55 6.85 5.85 7.15 5.85 7.65C5.85 8.15 5.55 8.45 5.05 8.45H3.9"
        stroke="currentColor"
        strokeWidth="1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M7.1 5.9V8.9M7.1 7.25C7.35 6.95 7.68 6.85 8.05 6.85C8.55 6.85 8.85 7.18 8.85 7.7V8.9"
        stroke="currentColor"
        strokeWidth="1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M10.15 10.1V6.85H11.3C11.8 6.85 12.1 7.15 12.1 7.65C12.1 8.15 11.8 8.45 11.3 8.45H10.15"
        stroke="currentColor"
        strokeWidth="1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Minimalist R logo mark with offset orbit ring. */
function RMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.r, className)} aria-hidden="true">
      <ellipse
        cx="7.3"
        cy="7.1"
        rx="5.2"
        ry="3.6"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeOpacity="0.5"
      />
      <path
        d="M6.4 12.5V6.2H8.55C9.55 6.2 10.15 6.72 10.15 7.6C10.15 8.48 9.55 9 8.55 9H6.4M8.3 9L10.5 12.5"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Crisp M↓ Markdown outline frame. */
function MarkdownMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.md, className)} aria-hidden="true">
      <rect
        x="1.25"
        y="2.5"
        width="13.5"
        height="11"
        rx="2"
        fill="currentColor"
        fillOpacity="0.04"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d="M3.7 10.5V5.7L5.8 8.2L7.9 5.7V10.5"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M11.3 5.8V10.2M11.3 10.2L9.9 8.8M11.3 10.2L12.7 8.8"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Crisp </> angle bracket mark for HTML/XML. */
function HtmlMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.html, className)} aria-hidden="true">
      <path
        d="M5.2 4.6L1.8 8L5.2 11.4M10.8 4.6L14.2 8L10.8 11.4M9.1 3.5L6.9 12.5"
        stroke="currentColor"
        strokeWidth="1.28"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Minimalist Godot robot head silhouette in muted slate-blue. */
function GodotMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.godot, className)} aria-hidden="true">
      <path
        d="M3.1 5.6L4.3 2.7L6.0 3.7L6.8 2.3H9.2L10.0 3.7L11.7 2.7L12.9 5.6V10.4C12.9 12.4 11.1 13.7 8 13.7C4.9 13.7 3.1 12.4 3.1 10.4V5.6Z"
        fill="currentColor"
        fillOpacity="0.1"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      <circle cx="5.9" cy="7.7" r="1.0" fill="currentColor" />
      <circle cx="10.1" cy="7.7" r="1.0" fill="currentColor" />
      <path d="M8 7.9V9.2" stroke="currentColor" strokeWidth="1.05" strokeLinecap="round" />
      <path
        d="M3.3 10.4H5.6V11.4H10.4V10.4H12.7"
        stroke="currentColor"
        strokeWidth="0.95"
        strokeOpacity="0.78"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Minimalist clapperboard mark for Godot scenes (.tscn / .scn). */
function GodotSceneMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.godotScene, className)} aria-hidden="true">
      <rect
        x="2.2"
        y="2.7"
        width="11.6"
        height="10.6"
        rx="1.6"
        fill="currentColor"
        fillOpacity="0.08"
        stroke="currentColor"
        strokeWidth="1.15"
      />
      <path d="M2.2 6.1H13.8" stroke="currentColor" strokeWidth="1.1" />
      <path
        d="M5.4 2.7L4.1 6.1M8.7 2.7L7.4 6.1M11.9 2.7L10.6 6.1"
        stroke="currentColor"
        strokeWidth="1.0"
        strokeOpacity="0.8"
      />
    </svg>
  )
}

/** Minimalist isometric resource cube for Godot resources (.tres / .res). */
function GodotResourceMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.godotRes, className)} aria-hidden="true">
      <path
        d="M8 1.9L13.3 4.95V11.05L8 14.1L2.7 11.05V4.95Z"
        fill="currentColor"
        fillOpacity="0.09"
        stroke="currentColor"
        strokeWidth="1.18"
        strokeLinejoin="round"
      />
      <path
        d="M2.7 4.95L8 8L13.3 4.95M8 8V14.1"
        stroke="currentColor"
        strokeWidth="1.05"
        strokeOpacity="0.72"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Minimalist shaded orb for GDShader / GLSL shaders. */
function ShaderMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.shader, className)} aria-hidden="true">
      <circle
        cx="8"
        cy="8"
        r="5.75"
        fill="currentColor"
        fillOpacity="0.08"
        stroke="currentColor"
        strokeWidth="1.18"
      />
      <path
        d="M8 2.25A5.75 5.75 0 0 1 8 13.75A3.1 5.75 0 0 0 8 2.25Z"
        fill="currentColor"
        fillOpacity="0.32"
      />
      <path
        d="M4.8 6.0A3.4 3.4 0 0 1 6.7 4.4"
        stroke="currentColor"
        strokeWidth="1.05"
        strokeLinecap="round"
        strokeOpacity="0.78"
      />
    </svg>
  )
}

/** Minimalist Docker whale & stacked containers silhouette. */
function DockerMark({ className }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={cn(svgBase, TONE.docker, className)} aria-hidden="true">
      <rect x="3.5" y="6.35" width="2" height="2" rx="0.3" stroke="currentColor" strokeWidth="1" />
      <rect x="5.9" y="6.35" width="2" height="2" rx="0.3" stroke="currentColor" strokeWidth="1" />
      <rect x="8.3" y="6.35" width="2" height="2" rx="0.3" stroke="currentColor" strokeWidth="1" />
      <rect x="5.9" y="3.95" width="2" height="2" rx="0.3" stroke="currentColor" strokeWidth="1" />
      <path
        d="M1.7 8.7H11.6C12.3 8.7 12.8 8.2 12.95 7.5C13.5 7.65 14.1 7.5 14.45 7.1C14.35 7.95 13.85 8.65 12.95 9.1C12.25 11.6 9.8 13.1 6.75 13.1C3.65 13.1 1.7 11.45 1.7 8.7Z"
        fill="currentColor"
        fillOpacity="0.1"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinejoin="round"
      />
      <circle cx="4.15" cy="10.45" r="0.52" fill="currentColor" />
    </svg>
  )
}

export function isMarkdownFile(path: string): boolean {
  const lower = path.toLowerCase()
  return lower.endsWith(".md") || lower.endsWith(".mdx") || lower.endsWith(".markdown")
}

export function isHtmlFile(path: string): boolean {
  const lower = path.toLowerCase()
  return lower.endsWith(".html") || lower.endsWith(".htm")
}

export function isSvgFile(path: string): boolean {
  return path.toLowerCase().endsWith(".svg")
}

export function isPdfFile(path: string): boolean {
  return path.toLowerCase().endsWith(".pdf")
}

type MediaKind = "image" | "video" | "audio" | null

export function mediaKind(path: string): MediaKind {
  const name = basename(path).toLowerCase()
  const dot = name.lastIndexOf(".")
  const ext = dot > 0 ? name.slice(dot + 1) : ""
  if (["png", "jpg", "jpeg", "webp", "gif", "svg", "avif", "bmp", "ico", "heic", "heif", "hif", "tif", "tiff"].includes(ext))
    return "image"
  if (["mp4", "mov", "m4v", "webm", "ogv"].includes(ext)) return "video"
  if (["mp3", "wav", "m4a", "ogg", "flac", "aac"].includes(ext)) return "audio"
  return null
}

/** Image formats WKWebView doesn't reliably decode over `asset://` (converted via macOS `sips`). */
export function needsNativeImagePreview(path: string): boolean {
  const name = basename(path).toLowerCase()
  const dot = name.lastIndexOf(".")
  const ext = dot > 0 ? name.slice(dot + 1) : ""
  return ["heic", "heif", "hif", "tif", "tiff"].includes(ext)
}

/** True for binary media/documents that open directly in MediaView/PdfView instead of reading UTF-8 text. */
export function isBinaryMediaFile(path: string): boolean {
  if (isPdfFile(path)) return true
  const k = mediaKind(path)
  return k !== null && !isSvgFile(path)
}

/** Lowkey bespoke language icons with muted, editorial accents matching Aporia. */
export function FileIcon({ path, className }: { path: string; className?: string }) {
  const name = basename(path).toLowerCase()
  const dot = name.lastIndexOf(".")
  const ext = dot > 0 ? name.slice(dot + 1) : ""

  if (name === ".gitignore" || name === ".gitattributes" || name === ".gitmodules") {
    return <GitBranch className={cn(svgBase, TONE.git, className)} />
  }
  if (name === "dockerfile" || name.startsWith("dockerfile.") || name.startsWith("docker-compose")) {
    return <DockerMark className={className} />
  }
  if (name.endsWith(".lock") || name === "package-lock.json" || name === "pnpm-lock.yaml" || name === "yarn.lock") {
    return <Lock className={cn(svgBase, TONE.lock, className)} />
  }
  if (name === ".env" || name.startsWith(".env.")) {
    return <SlidersHorizontal className={cn(svgBase, TONE.config, className)} />
  }
  if (name === "makefile" || name === "justfile") {
    return <Terminal className={cn(svgBase, TONE.shell, className)} />
  }

  switch (ext) {
    case "md":
    case "mdx":
    case "markdown":
      return <MarkdownMark className={className} />
    case "tsx":
    case "jsx":
      return <ReactMark className={className} />
    case "vue":
      return <VueMark className={className} />
    case "svelte":
      return <SvelteMark className={className} />
    case "astro":
      return <AstroMark className={className} />
    case "ts":
    case "mts":
    case "cts":
      return <TypeScriptMark className={className} />
    case "js":
    case "mjs":
    case "cjs":
      return <JavaScriptMark className={className} />
    case "py":
    case "pyi":
    case "ipynb":
      return <PythonMark className={className} />
    case "rs":
      return <RustMark className={className} />
    case "go":
      return <GoMark className={className} />
    case "c":
    case "h":
      return <CMark className={className} />
    case "cpp":
    case "cc":
    case "cxx":
    case "hpp":
      return <CppMark className={className} />
    case "cs":
      return <CSharpMark className={className} />
    case "swift":
      return <SwiftMark className={className} />
    case "java":
      return <JavaMark className={className} />
    case "kt":
    case "kts":
      return <KotlinMark className={className} />
    case "rb":
      return <RubyMark className={className} />
    case "php":
      return <PhpMark className={className} />
    case "zig":
      return <ZigMark className={className} />
    case "calx":
      return <CalxMark className={className} />
    case "lua":
      return <LuaMark className={className} />
    case "gd":
    case "godot":
    case "gdextension":
      return <GodotMark className={className} />
    case "tscn":
    case "scn":
    case "escn":
      return <GodotSceneMark className={className} />
    case "tres":
    case "res":
      return <GodotResourceMark className={className} />
    case "gdshader":
    case "gdshaderinc":
    case "glsl":
    case "vert":
    case "frag":
    case "comp":
    case "geom":
    case "tesc":
    case "tese":
    case "wgsl":
    case "hlsl":
      return <ShaderMark className={className} />
    case "uid":
      return <Hash className={cn(svgBase, TONE.lock, className)} />
    case "import":
      return <SlidersHorizontal className={cn(svgBase, TONE.lock, className)} />
    case "glb":
    case "gltf":
    case "obj":
    case "fbx":
    case "blend":
    case "dae":
    case "stl":
      return <Box className={cn(svgBase, TONE.image, className)} />
    case "r":
      return <RMark className={className} />
    case "json":
    case "jsonc":
    case "jsonl":
      return <Braces className={cn(svgBase, TONE.json, className)} />
    case "toml":
    case "yaml":
    case "yml":
    case "ini":
    case "conf":
    case "cfg":
      return <SlidersHorizontal className={cn(svgBase, TONE.config, className)} />
    case "sh":
    case "bash":
    case "zsh":
    case "fish":
    case "ps1":
      return <Terminal className={cn(svgBase, TONE.shell, className)} />
    case "css":
    case "scss":
    case "sass":
    case "less":
      return <Hash className={cn(svgBase, TONE.css, className)} />
    case "html":
    case "htm":
    case "xml":
    case "plist":
      return <HtmlMark className={className} />
    case "sql":
    case "db":
    case "sqlite":
    case "sqlite3":
      return <Database className={cn(svgBase, TONE.sql, className)} />
    case "csv":
    case "tsv":
    case "xlsx":
    case "xls":
      return <FileSpreadsheet className={cn(svgBase, TONE.data, className)} />
    case "png":
    case "jpg":
    case "jpeg":
    case "webp":
    case "gif":
    case "svg":
    case "avif":
    case "ico":
    case "bmp":
    case "heic":
    case "heif":
    case "hif":
    case "tif":
    case "tiff":
      return <Image className={cn(svgBase, TONE.image, className)} />
    case "mp4":
    case "mov":
    case "m4v":
    case "webm":
    case "ogv":
    case "mkv":
    case "avi":
      return <Film className={cn(svgBase, TONE.image, className)} />
    case "mp3":
    case "wav":
    case "m4a":
    case "ogg":
    case "flac":
    case "aac":
      return <Music className={cn(svgBase, TONE.image, className)} />
    case "pdf":
      return <FileText className={cn(svgBase, TONE.pdf, className)} />
    case "tex":
    case "sty":
    case "cls":
    case "txt":
    case "log":
      return <FileText className={cn(svgBase, TONE.doc, className)} />
    case "bib":
      return <BookOpen className={cn(svgBase, TONE.doc, className)} />
    default:
      return ext ? (
        <FileCode2 className={cn(svgBase, TONE.neutral, className)} />
      ) : (
        <File className={cn(svgBase, TONE.neutral, className)} />
      )
  }
}
