const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface BGItem {
  title: string;
  link: string;
  date: string | null;
  isAdit: boolean;
  number: string | null;
}

interface BGResponse {
  success: boolean;
  items: BGItem[];
  todayBG: BGItem | null;
  lastBG: BGItem | null;
  error?: string;
}

// Mapa de meses em português
const MONTHS_PT: Record<string, number> = {
  'JAN': 0, 'FEV': 1, 'MAR': 2, 'ABR': 3, 'MAI': 4, 'JUN': 5,
  'JUL': 6, 'AGO': 7, 'SET': 8, 'OUT': 9, 'NOV': 10, 'DEZ': 11
};

function parseDate(dateStr: string): Date | null {
  // Formato esperado: "20 JAN 2026"
  const match = dateStr.match(/(\d{1,2})\s+([A-Z]{3})\s+(\d{4})/i);
  if (!match) return null;
  
  const day = parseInt(match[1], 10);
  const month = MONTHS_PT[match[2].toUpperCase()];
  const year = parseInt(match[3], 10);
  
  if (month === undefined) return null;
  
  return new Date(year, month, day);
}

function extractBGItems(html: string, baseUrl: string): BGItem[] {
  const items: BGItem[] = [];
  
  // Procura por links de BG no HTML
  // Padrão típico: <a href="...">BG N.º 12, de 20 JAN 2026</a>
  const linkRegex = /<a[^>]+href=["']([^"']+)["'][^>]*>([^<]*(?:BG|ADIT)[^<]*)<\/a>/gi;
  
  let match;
  while ((match = linkRegex.exec(html)) !== null) {
    const rawLink = match[1];
    const title = match[2].trim();
    
    // Ignora se não for um BG válido
    if (!title.match(/BG|Boletim/i)) continue;
    
    // Extrai informações
    const isAdit = /ADIT\.?\s*BG/i.test(title);
    
    // Extrai número do BG
    const numberMatch = title.match(/N\.?º?\s*(\d+)/i);
    const number = numberMatch ? numberMatch[1] : null;
    
    // Extrai data
    const dateMatch = title.match(/(\d{1,2})\s+([A-Z]{3})\s+(\d{4})/i);
    const dateStr = dateMatch ? `${dateMatch[1]} ${dateMatch[2].toUpperCase()} ${dateMatch[3]}` : null;
    
    // Constrói URL completa
    let link = rawLink;
    if (!link.startsWith('http')) {
      const urlObj = new URL(baseUrl);
      if (link.startsWith('/')) {
        link = `${urlObj.protocol}//${urlObj.host}${link}`;
      } else {
        const basePath = baseUrl.substring(0, baseUrl.lastIndexOf('/') + 1);
        link = `${basePath}${link}`;
      }
    }
    
    items.push({
      title,
      link,
      date: dateStr,
      isAdit,
      number
    });
  }
  
  return items;
}

function findTodayBG(items: BGItem[], includeAdit: boolean): BGItem | null {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  
  for (const item of items) {
    if (!item.date) continue;
    if (!includeAdit && item.isAdit) continue;
    
    const itemDate = parseDate(item.date);
    if (!itemDate) continue;
    
    if (itemDate.getTime() === today.getTime()) {
      return item;
    }
  }
  
  return null;
}

function findLastBG(items: BGItem[], includeAdit: boolean): BGItem | null {
  let lastItem: BGItem | null = null;
  let lastDate: Date | null = null;
  
  for (const item of items) {
    if (!item.date) continue;
    if (!includeAdit && item.isAdit) continue;
    
    const itemDate = parseDate(item.date);
    if (!itemDate) continue;
    
    if (!lastDate || itemDate > lastDate) {
      lastDate = itemDate;
      lastItem = item;
    }
  }
  
  return lastItem;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { url, includeAdit = false } = await req.json();

    if (!url) {
      return new Response(
        JSON.stringify({ success: false, error: 'URL é obrigatória' } as BGResponse),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('Buscando BGs de:', url);

    const response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
      }
    });

    if (!response.ok) {
      console.error('Erro ao buscar página:', response.status);
      return new Response(
        JSON.stringify({ 
          success: false, 
          error: `Erro ao acessar a página: ${response.status}` 
        } as BGResponse),
        { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const html = await response.text();
    const items = extractBGItems(html, url);
    
    console.log(`Encontrados ${items.length} itens de BG`);

    const todayBG = findTodayBG(items, includeAdit);
    const lastBG = findLastBG(items, includeAdit);

    const result: BGResponse = {
      success: true,
      items,
      todayBG,
      lastBG
    };

    return new Response(
      JSON.stringify(result),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Erro ao processar requisição:', error);
    const errorMessage = error instanceof Error ? error.message : 'Erro desconhecido';
    return new Response(
      JSON.stringify({ success: false, error: errorMessage } as BGResponse),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
