import { WIN_SECONDS } from '../shared/soundtrack.ts'

// Snap the nearer edge, without letting the two targets overlap on long tracks.
export function snapSelection(start: number, head: number, duration: number, width: number, seconds = WIN_SECONDS) {
  const tolerance = Math.min(8 * duration / width, seconds * .4)
  const endAligned = head - seconds
  if (head <= duration - seconds && Math.abs(start - head) <= tolerance) return head
  if (endAligned >= 0 && Math.abs(start - endAligned) <= tolerance) return endAligned
}
