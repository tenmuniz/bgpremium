import { supabase } from '@/integrations/supabase/client';

export interface BGItem {
  title: string;
  link: string;
  date: string | null;
  isAdit: boolean;
  number: string | null;
}

export interface BGResponse {
  success: boolean;
  items: BGItem[];
  todayBG: BGItem | null;
  lastBG: BGItem | null;
  auth?: {
    attempted: boolean;
    success: boolean;
  };
  error?: string;
}

export interface BGCredentials {
  username: string;
  password: string;
}

const MONTH_SLUGS = [
  'janeiro',
  'fevereiro',
  'marco',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
] as const;

/**
 * (Legado) URL da categoria no site antigo da PMPA. Hoje a fonte é o Gestor.Web:
 * a edge function fetch-bg ignora esta URL e usa só o mês da data consultada.
 * Os IDs do Joomla NÃO são sequenciais — a PMPA cria categorias com saltos.
 * Mantemos um mapa explícito por (ano, mês) para os meses já conhecidos.
 */
const CATEGORY_IDS: Record<number, Partial<Record<number, number>>> = {
  2026: {
    0: 2154,  // janeiro
    1: 2155,  // fevereiro
    2: 2156,  // março
    3: 2157,  // abril
    4: 2167,  // maio (PMPA pulou IDs)
  },
};

export function getCategoryUrlForMonth(year: number, monthIndex0: number): string {
  const safeMonth = Math.min(11, Math.max(0, monthIndex0));
  const slug = MONTH_SLUGS[safeMonth];

  const known = CATEGORY_IDS[year]?.[safeMonth];
  // Fallback: se mês desconhecido, estima a partir do último ID conhecido daquele ano
  const yearMap = CATEGORY_IDS[year] ?? {};
  const knownMonths = Object.keys(yearMap).map(Number).sort((a, b) => a - b);
  let categoryId = known;
  if (!categoryId) {
    if (knownMonths.length > 0) {
      const lastKnown = knownMonths[knownMonths.length - 1];
      categoryId = (yearMap[lastKnown] as number) + (safeMonth - lastKnown);
    } else {
      categoryId = 2154 + safeMonth;
    }
  }

  return `https://www.pm.pa.gov.br/bg-e-adit/category/${categoryId}-${slug}.html`;
}

export function getCategoryUrlForDate(date: Date): string {
  return getCategoryUrlForMonth(date.getFullYear(), date.getMonth());
}

export async function fetchBGStatus(
  url: string,
  includeAdit: boolean = false,
  credentials?: BGCredentials,
  targetDate?: string
): Promise<BGResponse> {
  try {
    const { data, error } = await supabase.functions.invoke('fetch-bg', {
      body: { url, includeAdit, credentials, targetDate }
    });

    if (error) {
      console.error('Erro na função edge:', error);
      return {
        success: false,
        items: [],
        todayBG: null,
        lastBG: null,
        error: error.message || 'Erro ao verificar BG'
      };
    }

    return data as BGResponse;
  } catch (err) {
    console.error('Erro ao chamar API:', err);
    return {
      success: false,
      items: [],
      todayBG: null,
      lastBG: null,
      error: err instanceof Error ? err.message : 'Erro de conexão'
    };
  }
}

// Formata data atual no padrão brasileiro
export function formatTodayDate(): string {
  return formatDate(new Date());
}

export function formatDate(date: Date): string {
  const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
  const d = new Date(date);
  const day = d.getDate().toString().padStart(2, '0');
  const month = months[d.getMonth()];
  const year = d.getFullYear();
  return `${day} ${month} ${year}`;
}
