import {CategoryMeta, HardwareCategory, StoreId, StoreInfo} from '../types/hardware';

export const STORES: Record<StoreId, StoreInfo> = {
  lifeinformatica: {
    id: 'lifeinformatica',
    name: 'LIFE Informàtica',
    shortName: 'LIFE',
    domain: 'lifeinformatica.com',
    monogram: 'LI',
    accentHex: '#0F766E',
    accentBgHex: '#F0FDFA',
    typicalShippingLabel: 'Est. 4,95 €',
    searchBaseUrl: 'https://lifeinformatica.com/?post_type=product&s=',
  },
  reichelt_es: {
    id: 'reichelt_es',
    name: 'Reichelt España',
    shortName: 'Reichelt',
    domain: 'reichelt.com',
    monogram: 'RC',
    accentHex: '#1E40AF',
    accentBgHex: '#EFF6FF',
    typicalShippingLabel: 'Est. 5,95 €',
    searchBaseUrl: 'https://www.reichelt.com/es/es/index.html?ACTION=446&q=',
  },
  alternate_es: {
    id: 'alternate_es',
    name: 'Alternate España',
    shortName: 'Alternate',
    domain: 'alternate.es',
    monogram: 'AL',
    accentHex: '#B45309',
    accentBgHex: '#FFFBEB',
    typicalShippingLabel: 'Est. 5,99 €',
    searchBaseUrl: 'https://www.alternate.es/listing.xhtml?q=',
  },
  ldlc_es: {
    id: 'ldlc_es',
    name: 'LDLC España',
    shortName: 'LDLC',
    domain: 'ldlc.com',
    monogram: 'LD',
    accentHex: '#0E5A8A',
    accentBgHex: '#EFF6FF',
    typicalShippingLabel: 'Est. 5,95 €',
    searchBaseUrl: 'https://www.ldlc.com/es-es/buscar/',
  },
  materiel_net: {
    id: 'materiel_net',
    name: 'Materiel.net (envío ES)',
    shortName: 'Materiel',
    domain: 'materiel.net',
    monogram: 'MT',
    accentHex: '#4338CA',
    accentBgHex: '#EEF2FF',
    typicalShippingLabel: 'Est. 6,95 €',
    searchBaseUrl: 'https://www.materiel.net/recherche/',
  },
  pccomponentes: {
    id: 'pccomponentes',
    name: 'PcComponentes',
    shortName: 'PcComp',
    domain: 'pccomponentes.com',
    monogram: 'PC',
    accentHex: '#C2410C',
    accentBgHex: '#FFF7ED',
    typicalShippingLabel: 'Gratis >50 € o 3,95 €',
    searchBaseUrl: 'https://www.pccomponentes.com/buscar/?query=',
  },
  mediamarkt: {
    id: 'mediamarkt',
    name: 'MediaMarkt',
    shortName: 'MediaMarkt',
    domain: 'mediamarkt.es',
    monogram: 'MM',
    accentHex: '#B91C1C',
    accentBgHex: '#FEF2F2',
    typicalShippingLabel: 'Gratis >49 € o 3,99 €',
    searchBaseUrl: 'https://www.mediamarkt.es/es/search.html?query=',
  },
  appinformatica: {
    id: 'appinformatica',
    name: 'APP Informática',
    shortName: 'APP Info',
    domain: 'appinformatica.com',
    monogram: 'AP',
    accentHex: '#0E5A8A',
    accentBgHex: '#EFF6FF',
    typicalShippingLabel: 'Recogida o 5,95 €',
    searchBaseUrl: 'https://www.appinformatica.com/buscar?q=',
  },
  coolmod: {
    id: 'coolmod',
    name: 'Coolmod',
    shortName: 'Coolmod',
    domain: 'coolmod.com',
    monogram: 'CM',
    accentHex: '#1D4ED8',
    accentBgHex: '#EEF2FF',
    typicalShippingLabel: 'Gratis >150 € o 4,95 €',
    searchBaseUrl: 'https://www.coolmod.com/buscar/?q=',
  },
  amazon_es: {
    id: 'amazon_es',
    name: 'Amazon España',
    shortName: 'Amazon ES',
    domain: 'amazon.es',
    monogram: 'AZ',
    accentHex: '#334155',
    accentBgHex: '#F1F5F9',
    typicalShippingLabel: 'Gratis Prime o 3,99 €',
    searchBaseUrl: 'https://www.amazon.es/s?k=',
  },
  idealo_es: {
    id: 'idealo_es',
    name: 'idealo.es',
    shortName: 'idealo',
    domain: 'idealo.es',
    monogram: 'ID',
    accentHex: '#0369A1',
    accentBgHex: '#F0F9FF',
    typicalShippingLabel: 'Comparador España',
    searchBaseUrl: 'https://www.idealo.es/resultados.html?q=',
  },
};

export const STORE_IDS: StoreId[] = [
  'lifeinformatica',
  'reichelt_es',
  'alternate_es',
  'ldlc_es',
  'materiel_net',
  'pccomponentes',
  'mediamarkt',
  'appinformatica',
  'coolmod',
  'amazon_es',
  'idealo_es',
];

export const STORE_LIST: StoreInfo[] = STORE_IDS.map((id) => STORES[id]);

export const CATEGORY_LIST: CategoryMeta[] = [
  {
    id: 'CPU',
    slug: 'cpu',
    label: 'CPU',
    spanishTitle: 'Procesadores',
    spanishDescription:
      'TOP 50 extraído directamente del HTML de PassMark CPU Mark (actualización diaria 24 h). Pulsa un modelo para consultar precios en tiempo real.',
    benchmarkUnit: 'pts',
    benchmarkLabel: 'Puntuación CPU Mark',
    secondaryMetricLabel: 'Referencia PassMark',
    passmarkUrl: 'https://www.cpubenchmark.net/high_end_cpus.html',
    imageUrl: '/src/assets/images/hw_cpu_studio_1797683334905.jpg',
    imageAlt: 'Procesador de escritorio fotografiado en estudio',
  },
  {
    id: 'Video Card',
    slug: 'video_card',
    label: 'Tarjeta Gráfica',
    spanishTitle: 'Tarjetas gráficas',
    spanishDescription:
      'TOP 50 extraído directamente del HTML de PassMark G3D Mark (actualización diaria 24 h). Pulsa una gráfica para consultar precios en tiempo real.',
    benchmarkUnit: 'pts',
    benchmarkLabel: 'Puntuación G3D Mark',
    secondaryMetricLabel: 'Referencia PassMark',
    passmarkUrl: 'https://www.videocardbenchmark.net/high_end_gpus.html',
    imageUrl: '/src/assets/images/hw_gpu_studio_1797683335116.jpg',
    imageAlt: 'Tarjeta gráfica de triple ventilador fotografiada en estudio',
  },
  {
    id: 'Hard Drive',
    slug: 'hard_drive',
    label: 'Disco Duro',
    spanishTitle: 'Discos y SSD',
    spanishDescription:
      'TOP 50 extraído directamente del HTML de PassMark Disk Mark (actualización diaria 24 h). Pulsa un disco para consultar precios en tiempo real.',
    benchmarkUnit: 'pts',
    benchmarkLabel: 'Puntuación Disk Mark',
    secondaryMetricLabel: 'Referencia PassMark',
    passmarkUrl: 'https://www.harddrivebenchmark.net/high_end_drives.html',
    imageUrl: '/src/assets/images/hw_ssd_studio_1797683336362.jpg',
    imageAlt: 'Unidad SSD M.2 NVMe fotografiada en estudio',
  },
  {
    id: 'RAM',
    slug: 'ram',
    label: 'RAM',
    spanishTitle: 'Memoria RAM',
    spanishDescription:
      'TOP 50 DDR5 extraído directamente del HTML de PassMark Memory Read (actualización diaria 24 h). Pulsa un kit para consultar precios en tiempo real.',
    benchmarkUnit: 'MB/s',
    benchmarkLabel: 'Lectura DDR5 (MB/s)',
    secondaryMetricLabel: 'Rendimiento',
    passmarkUrl: 'https://www.memorybenchmark.net/read_uncached_ddr5.html',
    imageUrl: '/src/assets/images/hw_ram_studio_1797683336095.jpg',
    imageAlt: 'Par de módulos de memoria RAM DDR5 fotografiados en estudio',
  },
];

export const CATEGORY_MAP: Record<HardwareCategory, CategoryMeta> = CATEGORY_LIST.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<HardwareCategory, CategoryMeta>
);

export function buildStoreSearchUrl(storeId: StoreId, query: string): string {
  const base = STORES[storeId].searchBaseUrl;
  if (storeId === 'ldlc_es' || storeId === 'materiel_net') {
    return `${base}${encodeURIComponent(query)}/`;
  }
  return `${base}${encodeURIComponent(query)}`;
}
