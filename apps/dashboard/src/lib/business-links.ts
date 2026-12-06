export function businessWhatsAppLink(number: string | null, message: string) {
  if (!number || !/^[1-9]\d{6,14}$/.test(number)) return null;
  return `https://wa.me/${number}?text=${encodeURIComponent(message)}`;
}
