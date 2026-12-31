import { useId } from "react";
import styles from "./generation-queue.module.css";

// Keep the artwork in one coordinate system. The turning leaf pivots at the
// book's spine, independent of the server-driven position shown below it.
export function QueueBook() {
  const id = useId();
  const paint = (name: string) => `url(#${id}-${name})`;
  return (
    <svg viewBox="0 0 520 238" className={styles.art} fill="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`${id}-cover`} x2=".6" y2="1">
          <stop stopColor="#428bf4" /><stop offset="1" stopColor="var(--pbl-teacher)" />
        </linearGradient>
        <linearGradient id={`${id}-paper`}>
          <stop stopColor="#f6faff" /><stop offset=".46" stopColor="white" /><stop offset=".86" stopColor="#eaf2ff" /><stop offset="1" stopColor="#b7cff6" />
        </linearGradient>
        <linearGradient id={`${id}-ribbon`} x2=".4" y2="1">
          <stop stopColor="#64e3d5" /><stop offset="1" stopColor="#089f9d" />
        </linearGradient>
        <linearGradient id={`${id}-gold`} x2=".65" y2="1">
          <stop stopColor="#ffdf82" /><stop offset="1" stopColor="#f59a20" />
        </linearGradient>
        <radialGradient id={`${id}-shadow`}>
          <stop stopColor="#2253a7" stopOpacity=".23" /><stop offset="1" stopColor="#2253a7" stopOpacity="0" />
        </radialGradient>
        <path id={`${id}-leaf`} d="M260 102Q221 72 158 90L134 175Q205 158 260 197Z" />
        <path id={`${id}-star`} d="M0-17C2-6 5-3 15 0 5 2 2 6 0 17-2 6-5 3-15 0-5-3-2-6 0-17Z" />
      </defs>

      <g stroke="#9ebce9" strokeDasharray="2 6" strokeLinecap="round" strokeWidth="1.5">
        <path d="M128 190C12 158 23 93 153 80S351 118 435 111C510 105 493 169 413 182" />
        <path d="M126 112C157 34 249 21 316 42Q350 53 376 74" />
      </g>
      <circle cx="56" cy="151" r="4" fill="#62c6c8" />
      <circle cx="452" cy="111" r="3.5" fill="#629bfa" />
      <circle cx="316" cy="42" r="3" fill="#86afed" />
      <g transform="translate(244 57)">
        <use href={`#${id}-star`} fill={paint("gold")} className={styles.spark} />
        <use href={`#${id}-star`} fill="#46c6c2" transform="translate(22 -12) scale(.48)" />
      </g>
      <g transform="translate(428 154) scale(.62)">
        <use href={`#${id}-star`} fill={paint("gold")} className={styles.sparkLate} />
      </g>
      <g transform="translate(71 55) scale(.52)">
        <use href={`#${id}-star`} fill="#679ef8" className={styles.sparkLate} />
      </g>

      <g className={styles.notes}>
        <g transform="translate(85 65) rotate(-14 30 36)">
          <rect y="5" width="60" height="74" rx="9" fill="#cedff9" />
          <rect width="60" height="75" rx="9" fill="white" stroke="#b5cef4" strokeWidth="1.5" />
          <path d="M13 17H33M13 26H44" stroke="#9dc2fb" strokeWidth="4" strokeLinecap="round" />
          <rect x="13" y="48" width="8" height="13" rx="2" fill="#80b4fc" />
          <rect x="26" y="39" width="8" height="22" rx="2" fill="#397fe4" />
          <rect x="39" y="33" width="8" height="28" rx="2" fill={paint("ribbon")} />
        </g>
      </g>
      <g className={styles.picture}>
        <g transform="translate(365 46) rotate(12 32 26)">
          <rect y="4" width="66" height="56" rx="9" fill="#cbdefb" />
          <rect width="66" height="56" rx="9" fill="white" stroke="#bdd4f6" strokeWidth="1.5" />
          <rect x="7" y="7" width="52" height="42" rx="5" fill="#e3f2ff" />
          <circle cx="21" cy="19" r="6" fill={paint("gold")} />
          <path d="M19 49 42 21Q45 18 48 21L59 34V44Q59 49 54 49Z" fill={paint("ribbon")} />
          <path d="M7 39 20 29Q23 27 26 30L46 49H12Q7 49 7 44Z" fill="#4d91ee" />
        </g>
      </g>

      <ellipse cx="259" cy="209" rx="174" ry="18" fill={paint("shadow")} />
      <path d="M146 104Q201 85 260 114Q319 85 374 104L406 189Q408 198 398 197Q326 190 272 210Q260 216 248 210Q194 190 122 197Q112 198 114 189Z" fill={paint("cover")} />
      <path d="M151 99Q214 84 260 112Q306 84 369 99L395 189Q316 178 260 205Q204 178 125 189Z" fill="#aac9f5" stroke="#e3efff" strokeWidth="2" strokeLinejoin="round" />
      <path d="M151 97Q214 82 260 107Q306 82 369 97L392 183Q309 171 260 202Q211 171 128 183Z" fill="#ecf4ff" stroke="#9ebeea" strokeWidth="1.5" />
      <use href={`#${id}-leaf`} fill={paint("paper")} stroke="#b6cff5" />
      <use href={`#${id}-leaf`} transform="translate(520) scale(-1 1)" fill={paint("paper")} stroke="#b6cff5" />
      <g strokeLinecap="round">
        <path d="M176 109Q195 105 214 109" stroke="#548dec" strokeWidth="7" />
        <path d="M171 125Q206 118 236 131M167 139Q203 132 236 145M163 153Q191 148 215 154" stroke="#c5dbf9" strokeWidth="4.5" />
        <path d="M285 114Q311 101 343 106M285 128Q312 115 348 121M285 142Q316 129 352 136M285 156Q309 146 330 148" stroke="#c5dbf9" strokeWidth="4.5" />
      </g>
      <g className={styles.leaf}>
        <use href={`#${id}-leaf`} fill={paint("paper")} stroke="#b6cff5" />
        <path d="M170 117Q200 109 235 122M166 132Q199 124 235 137M162 147Q198 140 233 152" stroke="#c5dbf9" strokeWidth="4" strokeLinecap="round" />
      </g>
      <path d="M183 169Q193 168 201 170L192 215L184 206L172 213Z" fill={paint("ribbon")} />

      <g transform="translate(367 167)">
        <circle cy="5" r="42" fill="#073989" opacity=".18" />
        <circle r="42" fill={paint("cover")} />
        <circle r="35" fill="#fff" stroke="#c8ddff" strokeWidth="2" />
        {Array.from({ length: 12 }, (_, i) => (
          <path key={i} d="M0 -27V-30" transform={`rotate(${i * 30})`} stroke={i % 3 ? "#a8c3e9" : "#4274c6"} strokeWidth="2.5" strokeLinecap="round" />
        ))}
        <path d="M-13-9 0 0 15-17" stroke="#194b9e" strokeLinecap="round" strokeLinejoin="round" strokeWidth="4.5" />
        <path d="M0 6V-24" className={styles.hand} stroke="#ef9829" strokeLinecap="round" strokeWidth="2" />
        <circle r="4" fill="#f4a52d" />
      </g>
    </svg>
  );
}
