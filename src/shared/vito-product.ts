export const vitoProduct = {
  name: 'Vito',
  fullName: 'Vito Nautika',
  desk: 'ALAI charter desk',
  tagline: 'Charter ops chat with staged mail and Approve+Send.',
  bookingPath: '/booking',
  bookingLabel: 'Booking',
} as const;

export function productTitle(page?: string) {
  return page ? `${page} · ${vitoProduct.name}` : vitoProduct.name;
}
