export const roomCodePattern = /^[A-Z0-9]{6}$/i
const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

export function randomRoomCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), n => alphabet[n & 31]).join('')
}
