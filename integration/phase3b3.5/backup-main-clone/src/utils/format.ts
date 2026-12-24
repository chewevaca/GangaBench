const eurFormatter = new Intl.NumberFormat('es-ES', {
  style: 'currency',
  currency: 'EUR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const scoreFormatter = new Intl.NumberFormat('es-ES', {
  maximumFractionDigits: 0,
});

const ratioFormatter = new Intl.NumberFormat('es-ES', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

const dateTimeFormatter = new Intl.DateTimeFormat('es-ES', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

const shortDateFormatter = new Intl.DateTimeFormat('es-ES', {
  day: 'numeric',
  month: 'short',
});

export function formatEur(amount: number): string {
  return eurFormatter.format(amount);
}

export function formatScore(score: number): string {
  return scoreFormatter.format(score);
}

export function formatRatio(ptsPerEur: number): string {
  return `${ratioFormatter.format(ptsPerEur)} pts/€`;
}

export function formatCheckedDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return dateTimeFormatter.format(date);
}

export function formatShortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return shortDateFormatter.format(date);
}

export function formatShipping(shippingEur: number): string {
  return shippingEur <= 0 ? 'Envío gratis' : `+${formatEur(shippingEur)} envío`;
}
