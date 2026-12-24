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

export function formatCheckedDate(iso: string | null | undefined): string {
  if (!iso || typeof iso !== 'string') {
    return 'Fecha no disponible';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return 'Fecha no disponible';
  }
  return dateTimeFormatter.format(date);
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso || typeof iso !== 'string') {
    return 'Fecha no disponible';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return 'Fecha no disponible';
  }
  return shortDateFormatter.format(date);
}

export function formatShipping(shippingEur: number | null | undefined): string {
  if (shippingEur === null || shippingEur === undefined || !Number.isFinite(shippingEur)) {
    return 'Envío por confirmar';
  }
  return shippingEur <= 0 ? 'Envío gratis' : `Envío ${formatEur(shippingEur)}`;
}
