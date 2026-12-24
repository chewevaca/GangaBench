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

const dateKeyFormatter = new Intl.DateTimeFormat('es-ES', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

export function formatDateKey(dateKey: string | null | undefined): string {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    return 'Fecha no disponible';
  }
  const parsed = new Date(`${dateKey}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) {
    return 'Fecha no disponible';
  }
  return dateKeyFormatter.format(parsed);
}

const shortDateKeyFormatter = new Intl.DateTimeFormat('es-ES', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

export function formatShortDateKey(dateKey: string | null | undefined): string {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    return '—';
  }
  const parsed = new Date(`${dateKey}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) {
    return '—';
  }
  return shortDateKeyFormatter.format(parsed);
}

export function formatPriceSource(source?: string | null): string {
  switch (source) {
    case 'direct_html':
      return 'HTML en tiempo real';
    case 'search_index':
      return 'Referencia indexada';
    case 'affiliate_feed':
      return 'Feed afiliado';
    case 'manual_import':
      return 'Importación manual';
    default:
      return 'Caché diaria';
  }
}

export function formatAvailabilityStatus(
  status?: string | null,
  inStock?: boolean | null
): {label: string; tone: 'ok' | 'warn' | 'muted' | 'danger'} {
  switch (status) {
    case 'confirmed_in_stock':
      return {label: 'En stock', tone: 'ok'};
    case 'confirmed_out_of_stock':
      return {label: 'Sin stock', tone: 'danger'};
    case 'confirmed_unavailable':
      return {label: 'No disponible', tone: 'danger'};
    case 'stale_suspect':
      return {label: 'Antigua / sin verificar', tone: 'warn'};
    case 'unconfirmed_last_sync':
      return {label: 'Sin confirmar hoy', tone: 'warn'};
    default:
      if (inStock === true) return {label: 'En stock', tone: 'ok'};
      if (inStock === false) return {label: 'Sin stock', tone: 'danger'};
      return {label: 'Stock por confirmar', tone: 'muted'};
  }
}
