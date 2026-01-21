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

// Gera URL base para o mês atual
export function getMonthUrl(baseUrl: string, year: number, month: number): string {
  const monthNames = [
    'janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho',
    'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'
  ];
  
  // Padrão esperado: https://www.pm.pa.gov.br/bg-e-adit/category/XXXX-mes.html
  // Onde XXXX é um ID que varia por ano/mês
  
  // Por enquanto, substitui o mês na URL se possível
  const monthName = monthNames[month];
  let url = baseUrl;
  
  // Tenta substituir mês na URL
  for (const m of monthNames) {
    if (url.toLowerCase().includes(m)) {
      url = url.replace(new RegExp(m, 'i'), monthName);
      break;
    }
  }
  
  return url;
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
