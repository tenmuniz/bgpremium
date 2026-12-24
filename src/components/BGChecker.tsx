import { useState, useEffect, useCallback, useRef } from 'react';
import { Search, Clock, XCircle, Loader2, FileText, Download, RefreshCw, Bell, BellOff, Send, MessageCircle, Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { fetchBGStatus, formatDate, BGItem, BGResponse, getCategoryUrlForDate } from '@/lib/bg-api';
import { toast } from 'sonner';
import { BGDatePicker } from '@/components/BGDatePicker';
import { supabase } from '@/integrations/supabase/client';
import {
  isPushSupported,
  getPermissionState,
  subscribeToPush,
  unsubscribeFromPush,
  isSubscribedToPush,
  sendTestPushNotification,
} from '@/lib/push-notifications';

const AUTO_CHECK_INTERVAL = 5 * 60 * 1000; // 5 minutos

const formatTime = (date: Date) =>
  date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Retorna true se agora é dia útil (seg-sex) e >= 20h */
const isAutoCheckWindow = () => {
  const now = new Date();
  const day = now.getDay(); // 0=dom, 6=sab
  const hour = now.getHours();
  return day >= 1 && day <= 5 && hour >= 20;
};

export function BGChecker() {
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<BGResponse | null>(null);
  const [includeAdit, setIncludeAdit] = useState(true);
  const [selectedDate, setSelectedDate] = useState<Date>(() => new Date());
  const [downloadingLink, setDownloadingLink] = useState<string | null>(null);
  const [sendingWhatsAppLink, setSendingWhatsAppLink] = useState<string | null>(null);
  const [sendingEmailLink, setSendingEmailLink] = useState<string | null>(null);
  const [sendingAllWhatsApp, setSendingAllWhatsApp] = useState(false);
  const [lastCheckTime, setLastCheckTime] = useState<Date | null>(null);
  const [nextCheckTime, setNextCheckTime] = useState<Date | null>(null);
  const [autoCheck, setAutoCheck] = useState(true);
  const [consecutiveErrors, setConsecutiveErrors] = useState(0);
  const [siteOffline, setSiteOffline] = useState(false);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isLoadingRef = useRef(false);
  const [pushSupported] = useState(() => isPushSupported());
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushLoading, setPushLoading] = useState(false);
  const [testLoading, setTestLoading] = useState(false);
  // Canal WhatsApp ligado/desligado (Configurações → Verificação automática).
  // Começa desligado para não mostrar os botões antes de saber a configuração.
  const [whatsappOn, setWhatsappOn] = useState(false);

  useEffect(() => {
    supabase.functions
      .invoke('check-settings', { body: { action: 'get' } })
      .then(({ data }) => {
        setWhatsappOn((data as { settings?: { whatsapp_enabled?: boolean } })?.settings?.whatsapp_enabled === true);
      })
      .catch(() => setWhatsappOn(false));
  }, []);

  // Check push subscription status on mount
  useEffect(() => {
    if (pushSupported) {
      isSubscribedToPush().then(setPushSubscribed);
    }
  }, [pushSupported]);

  const handleTogglePush = async () => {
    setPushLoading(true);
    try {
      if (pushSubscribed) {
        await unsubscribeFromPush();
        setPushSubscribed(false);
        toast.success('Notificações desativadas');
      } else {
        const ok = await subscribeToPush();
        if (ok) {
          setPushSubscribed(true);
          toast.success('Notificações ativadas!', {
            description: 'Você será notificado quando um novo BG for publicado.',
          });
        } else {
          toast.error('Permissão negada', {
            description: 'Permita notificações nas configurações do navegador.',
          });
        }
      }
    } catch (e) {
      toast.error('Erro ao configurar notificações');
      console.error(e);
    } finally {
      setPushLoading(false);
    }
  };

  const selectedDateStr = formatDate(selectedDate);

  const isSelectedDateToday = (() => {
    const now = new Date();
    return (
      selectedDate.getFullYear() === now.getFullYear() &&
      selectedDate.getMonth() === now.getMonth() &&
      selectedDate.getDate() === now.getDate()
    );
  })();

  const matchedItems = (() => {
    if (!result?.success) return [] as BGItem[];
    return result.items
      .filter((i) => i.date === selectedDateStr)
      .filter((i) => (includeAdit ? true : !i.isAdit));
  })();

  const performCheck = useCallback(async (silent = false) => {
    if (isLoadingRef.current) return;
    isLoadingRef.current = true;
    setIsLoading(true);
    if (!silent) setResult(null);

    try {
      const monthUrl = getCategoryUrlForDate(selectedDate);
      const response = await fetchBGStatus(monthUrl, includeAdit, undefined, selectedDateStr);
      setResult(response);
      setLastCheckTime(new Date());

      // Check if site is offline
      const offline = (response as any)?.siteOffline === true;
      setSiteOffline(offline);

      if (!response.success) {
        setConsecutiveErrors(prev => prev + 1);
        if (!silent) {
          toast.error(offline ? 'Site indisponível' : 'Erro ao verificar', {
            description: response.error
          });
        }
      } else {
        setConsecutiveErrors(0);
        setSiteOffline(false);
      }

      if (response.success && response.auth?.attempted && response.auth.success && !silent) {
        toast.success('Login realizado com sucesso');
      }

      // Notificar se encontrou BG novo em verificação automática
      if (silent && response.success) {
        const matched = response.items
          .filter((i) => i.date === selectedDateStr)
          .filter((i) => (includeAdit ? true : !i.isAdit));
        if (matched.length > 0) {
          toast.success('Novo BG detectado!', {
            description: `BG de ${selectedDateStr} está disponível.`,
          });
        }
      }
    } catch (error) {
      setConsecutiveErrors(prev => prev + 1);
      if (!silent) {
        toast.error('Erro de conexão', { description: 'Não foi possível conectar ao servidor' });
      }
    } finally {
      setIsLoading(false);
      isLoadingRef.current = false;
    }
  }, [selectedDate, includeAdit, selectedDateStr]);

  const handleCheck = () => { setConsecutiveErrors(0); performCheck(false); };

  // BG do dia já foi encontrado? Se sim, não precisa mais verificar automaticamente.
  const bgFoundToday = result?.success && matchedItems.length > 0 && isSelectedDateToday;

  // Auto-check a cada 5 minutos (apenas quando a data selecionada é hoje e BG ainda não foi encontrado)
  useEffect(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }

    // Pause auto-check after 3 consecutive errors (site likely down)
    const errorPause = consecutiveErrors >= 3;

    if (!autoCheck || !isSelectedDateToday || bgFoundToday || errorPause) {
      setNextCheckTime(null);
      return;
    }

    const tryCheck = (immediate = false) => {
      if (isAutoCheckWindow()) {
        performCheck(true);
        setNextCheckTime(new Date(Date.now() + AUTO_CHECK_INTERVAL));
      } else if (immediate) {
        setNextCheckTime(new Date(Date.now() + AUTO_CHECK_INTERVAL));
      }
    };

    tryCheck(true);

    intervalRef.current = setInterval(() => tryCheck(false), AUTO_CHECK_INTERVAL);

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [autoCheck, isSelectedDateToday, performCheck, bgFoundToday, consecutiveErrors]);

  const extractFilenameFromDisposition = (contentDisposition: string | null): string | null => {
    if (!contentDisposition) return null;
    // Ex: attachment; filename="BG N.º 12.pdf"; filename*=UTF-8''BG%20N.%C2%BA%2012.pdf
    const filenameStar = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    if (filenameStar) {
      try {
        return decodeURIComponent(filenameStar.replace(/"/g, '').trim());
      } catch {
        return filenameStar.replace(/"/g, '').trim();
      }
    }
    const filename = contentDisposition.match(/filename=([^;]+)/i)?.[1];
    if (!filename) return null;
    return filename.replace(/"/g, '').trim();
  };

  const handleDirectDownload = async (item: BGItem) => {
    setDownloadingLink(item.link);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);

    try {
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
      const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

      const res = await fetch(`${supabaseUrl}/functions/v1/download-bg`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${supabaseKey}`,
          apikey: supabaseKey,
        },
        body: JSON.stringify({ url: item.link }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errBody = await res.json().catch(() => ({ error: `Erro ${res.status}` }));
        toast.error('Falha no download direto', {
          description: errBody.error || 'Não foi possível baixar o arquivo.',
        });
        return;
      }

      const blob = await res.blob();
      const filename =
        extractFilenameFromDisposition(res.headers.get('content-disposition')) ??
        `${item.title.replace(/\s+/g, ' ').trim()}.pdf`;

      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
      toast.success('Download iniciado');
    } catch (e) {
      toast.error('Falha no download direto', {
        description:
          e instanceof Error && e.name === 'AbortError'
            ? 'O download demorou demais. Tente novamente.'
            : e instanceof Error
              ? e.message
              : 'Erro desconhecido.',
      });
    } finally {
      clearTimeout(timeout);
      setDownloadingLink(null);
    }
  };

  type ChannelResult = {
    sent?: number;
    failed?: number;
    total?: number;
    recipients?: number;
    skipped?: boolean;
    reason?: string;
    alreadyComplete?: boolean;
  };

  const invokeChannel = async (fn: string, body: Record<string, unknown>): Promise<ChannelResult> => {
    const { data, error } = await supabase.functions.invoke(fn, { body });
    if (error) throw error;
    const r = { ...(data as ChannelResult), ...(data as { error?: string }) };
    if ((data as { error?: string })?.error) throw new Error((data as { error?: string }).error);
    return r;
  };

  // force=true reenvia mesmo o que já saiu (botões de um arquivo só, que são
  // reenvio de propósito). O "Enviar tudo" usa force=false: o servidor pula o
  // que o envio automático já entregou, para ninguém receber o BG em dobro.
  const sendWhatsApp = (item: BGItem, bgDate: string, force = true) =>
    invokeChannel('send-bg-whatsapp', { bgUrl: item.link, bgTitle: item.title, bgDate, force });

  const sendEmail = (item: BGItem, bgDate: string, force = true) =>
    invokeChannel('send-bg-email', {
      bgDate,
      items: [{ url: item.link, title: item.title, isAdit: item.isAdit, number: item.number }],
      force,
    });

  const handleSendWhatsApp = async (item: BGItem) => {
    setSendingWhatsAppLink(item.link);
    try {
      const r = await sendWhatsApp(item, item.date);
      if (r.skipped) {
        toast.warning('Nada enviado', { description: r.reason ?? 'Sem destinatários ativos.' });
      } else {
        toast.success(`WhatsApp: enviado para ${r.sent}/${r.total} destinatário(s)`, {
          description: r.failed ? `${r.failed} falharam — verifique os números.` : undefined,
        });
      }
    } catch (e) {
      toast.error('Falha ao enviar via WhatsApp', {
        description: e instanceof Error ? e.message : 'Erro desconhecido',
      });
    } finally {
      setSendingWhatsAppLink(null);
    }
  };

  const handleSendEmail = async (item: BGItem) => {
    setSendingEmailLink(item.link);
    try {
      const r = await sendEmail(item, item.date);
      if (r.skipped) {
        toast.warning('Nada enviado por e-mail', { description: r.reason ?? 'Sem e-mails ativos.' });
      } else {
        toast.success(`E-mail: enviado para ${r.sent}/${r.total} destinatário(s)`, {
          description: r.failed ? `${r.failed} falharam — verifique o endereço.` : undefined,
        });
      }
    } catch (e) {
      toast.error('Falha ao enviar por e-mail', {
        description: e instanceof Error ? e.message : 'Erro desconhecido',
      });
    } finally {
      setSendingEmailLink(null);
    }
  };

  // Envia todos os arquivos do dia pelos dois canais. Uma falha de um canal não
  // impede o outro de sair.
  //
  // Cada arquivo é uma execução separada (a função só processa um PDF por vez
  // por causa do limite de tempo), mas elas não podem ficar em fila: em série,
  // 4 arquivos × 2 canais significavam ~8 downloads de PDF um atrás do outro.
  const SEND_CONCURRENCY = 2;

  const handleSendAll = async () => {
    if (matchedItems.length === 0) return;
    setSendingAllWhatsApp(true);

    const total = matchedItems.length;
    const toastId = `send-all-${Date.now()}`;
    const msg = (e: unknown) => (e instanceof Error ? e.message : 'Erro desconhecido');
    let waSent = 0, waTotal = 0, emSent = 0, emTotal = 0;
    let done = 0;
    let emAlready = 0;
    const errors: string[] = [];

    toast.loading(`Enviando ${total} arquivo(s) por ${whatsappOn ? 'WhatsApp e e-mail' : 'e-mail'}…`, { id: toastId });

    const runItem = async (item: BGItem) => {
      const [wa, em] = await Promise.allSettled([
        whatsappOn ? sendWhatsApp(item, selectedDateStr, false) : Promise.resolve<ChannelResult>({ sent: 0, total: 0 }),
        sendEmail(item, selectedDateStr, false),
      ]);

      if (wa.status === 'fulfilled') {
        waSent += wa.value.sent ?? 0;
        waTotal += wa.value.total ?? 0;
      } else {
        errors.push(`WhatsApp: ${msg(wa.reason)}`);
      }

      if (em.status === 'fulfilled') {
        emSent += em.value.sent ?? 0;
        emTotal += em.value.total ?? 0;
        if (em.value.alreadyComplete) emAlready++;
      } else {
        errors.push(`E-mail: ${msg(em.reason)}`);
      }

      done++;
      toast.loading(`Enviando… ${done}/${total}`, { id: toastId });
    };

    try {
      // Fila com concorrência limitada: rápido o bastante para não parecer
      // travado, e sem disparar todos os PDFs de uma vez no Gestor/WhatsApp.
      const queue = [...matchedItems];
      const workers = Array.from(
        { length: Math.min(SEND_CONCURRENCY, queue.length) },
        async () => {
          for (;;) {
            const item = queue.shift();
            if (!item) return;
            await runItem(item);
          }
        },
      );
      await Promise.all(workers);

      // Resumo por IA: desativado a pedido do comandante. O BG sai só por
      // WhatsApp e e-mail; a interpretação é feita fora, pelo Muse.
      const resumo = '';

      if (!whatsappOn && emAlready === total && errors.length === 0) {
        toast.success('Já enviado por e-mail', {
          id: toastId,
          description: `Os ${total} arquivo(s) já tinham saído no envio automático. Nada foi repetido.`,
        });
        return;
      }

      toast.success(whatsappOn ? `WhatsApp ${waSent}/${waTotal} · E-mail ${emSent}/${emTotal}` : `E-mail: ${emSent} enviado(s)`, {
        id: toastId,
        description:
          [...errors, emAlready ? `${emAlready} arquivo(s) já tinham saído e não foram repetidos` : '', resumo]
            .filter(Boolean)
            .join(' · ') || `${total} arquivo(s) enviados.`,
      });
    } catch (e) {
      toast.error('Falha ao enviar', { id: toastId, description: msg(e) });
    } finally {
      setSendingAllWhatsApp(false);
    }
  };

  return (
    <div className="w-full max-w-md mx-auto space-y-6">
      {/* Header com data + sino de notificação */}
      <div className="text-center space-y-1 relative">
        {/* Sino de push no canto superior direito */}
        {pushSupported && (
          <div className="absolute right-0 top-0 flex items-center gap-1">
            <button
              onClick={handleTogglePush}
              disabled={pushLoading || getPermissionState() === 'denied'}
              className="p-2 rounded-full transition-colors hover:bg-muted/50 disabled:opacity-40"
              title={pushSubscribed ? 'Desativar notificações' : 'Ativar notificações push'}
            >
              {pushLoading ? (
                <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
              ) : pushSubscribed ? (
                <Bell className="w-5 h-5 text-primary" />
              ) : (
                <BellOff className="w-5 h-5 text-muted-foreground" />
              )}
            </button>
            <button
              onClick={async () => {
                setTestLoading(true);
                try {
                  const ok = await sendTestPushNotification();
                  if (ok) {
                    toast.success('Notificação de teste enviada!', {
                      description: 'Verifique a barra de notificações do seu dispositivo.',
                    });
                  } else {
                    toast.error('Falha ao enviar notificação de teste', {
                      description: 'Verifique se as notificações push estão ativadas.',
                    });
                  }
                } catch (e) {
                  toast.error('Erro ao enviar teste');
                  console.error(e);
                }
                setTestLoading(false);
              }}
              disabled={testLoading || !pushSubscribed}
              className="p-2 rounded-full transition-colors hover:bg-muted/50 disabled:opacity-40"
              title="Enviar notificação de teste"
            >
              {testLoading ? (
                <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
              ) : (
                <Send className="w-5 h-5 text-muted-foreground" />
              )}
            </button>
          </div>
        )}
        <p className="text-sm text-muted-foreground">Verificando para</p>
        <div className="pt-2">
          <BGDatePicker value={selectedDate} onChange={setSelectedDate} />
        </div>
      </div>

      {/* Botão principal */}
      <Button
        onClick={handleCheck}
        disabled={isLoading}
        className="btn-hero w-full h-16 text-lg rounded-xl"
        size="lg"
      >
        {isLoading ? (
          <>
            <Loader2 className="w-5 h-5 mr-2 animate-spin" />
            Verificando...
          </>
        ) : (
          <>
            <Search className="w-5 h-5 mr-2" />
            {isSelectedDateToday ? 'Verificar BG de Hoje' : `Verificar BG (${selectedDateStr})`}
          </>
        )}
      </Button>

      {/* Opção de incluir ADIT */}
      <div className="flex items-center justify-center gap-3">
        <Switch
          id="include-adit"
          checked={includeAdit}
          onCheckedChange={setIncludeAdit}
        />
        <Label htmlFor="include-adit" className="text-sm text-muted-foreground cursor-pointer">
          Incluir ADIT. BG
        </Label>
      </div>

      {/* Auto-check toggle + info de última verificação */}
      <div className="rounded-lg border border-border/60 bg-card/50 px-4 py-3 space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <RefreshCw className={`w-4 h-4 text-muted-foreground ${autoCheck && isSelectedDateToday ? 'animate-spin-slow' : ''}`} />
            <Label htmlFor="auto-check" className="text-sm text-muted-foreground cursor-pointer">
              Verificação automática
            </Label>
          </div>
          <Switch
            id="auto-check"
            checked={autoCheck}
            onCheckedChange={setAutoCheck}
          />
        </div>

        {lastCheckTime && (
          <p className="text-xs text-muted-foreground text-center">
            <Clock className="w-3 h-3 inline mr-1" />
            Última verificação: <span className="font-medium text-foreground">{formatTime(lastCheckTime)}</span>
            {autoCheck && isSelectedDateToday && nextCheckTime && (
              <> · Próxima: <span className="font-medium text-foreground">{formatTime(nextCheckTime)}</span></>
            )}
          </p>
        )}

        {autoCheck && !isSelectedDateToday && (
          <p className="text-xs text-muted-foreground text-center italic">
            Automática apenas para a data de hoje.
          </p>
        )}

        {autoCheck && isSelectedDateToday && bgFoundToday && (
          <p className="text-xs text-success text-center italic">
            ✅ BG do dia encontrado — verificação pausada até amanhã.
          </p>
        )}

        {autoCheck && isSelectedDateToday && !bgFoundToday && consecutiveErrors >= 3 && (
          <p className="text-xs text-amber-500 text-center italic">
            ⚠️ Gestor.Web indisponível — verificação pausada.
            <button 
              onClick={() => { setConsecutiveErrors(0); performCheck(false); }}
              className="ml-1 underline hover:no-underline"
            >
              Tentar novamente
            </button>
          </p>
        )}

        {autoCheck && isSelectedDateToday && !bgFoundToday && consecutiveErrors < 3 && !isAutoCheckWindow() && (
          <p className="text-xs text-muted-foreground text-center italic">
            Ativa somente em dias úteis a partir das 20h.
          </p>
        )}
      </div>


      {siteOffline && result && !result.success && (
        <div className="card-elevated p-6 space-y-3 animate-in fade-in-50 slide-in-from-bottom-4 duration-300 text-center">
          <p className="text-2xl">🔌</p>
          <p className="text-sm font-medium text-foreground">Gestor.Web temporariamente indisponível</p>
          <p className="text-xs text-muted-foreground">
            O servidor está fora do ar ou com problemas de certificado SSL. A verificação será retomada automaticamente quando o site voltar.
          </p>
        </div>
      )}

      {result && !siteOffline && (
        <div className="card-elevated p-6 space-y-4 animate-in fade-in-50 slide-in-from-bottom-4 duration-300">
          {result.auth?.attempted && (
            <p
              className={
                result.auth.success
                  ? 'text-sm font-medium text-success text-center'
                  : 'text-sm font-medium text-destructive text-center'
              }
            >
              {result.auth.success ? 'Login realizado com sucesso' : 'Falha no login do Gestor.Web (verifique CPF/senha nos segredos)'}
            </p>
          )}
          {result.success ? (
            <>
              {matchedItems.length > 0 ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-center gap-2">
                    <span className="status-badge status-published">
                      <span className="pulse-dot bg-success" />
                      {isSelectedDateToday ? 'Publicado hoje' : 'Publicado'}
                    </span>
                  </div>
                  
                  <div className="space-y-2">
                    <p className="text-center text-sm text-muted-foreground">
                      Documentos de <span className="font-medium text-foreground">{selectedDateStr}</span>
                    </p>

                    {matchedItems.length >= 2 && (
                      <Button
                        onClick={handleSendAll}
                        disabled={sendingAllWhatsApp}
                        className="w-full h-10"
                        size="sm"
                      >
                        {sendingAllWhatsApp ? (
                          <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                        ) : (
                          <Send className="w-4 h-4 mr-2" />
                        )}
                        {whatsappOn
                          ? `Enviar tudo — WhatsApp + e-mail (${matchedItems.length} arquivos)`
                          : `Enviar tudo por e-mail (${matchedItems.length} arquivos)`}
                      </Button>
                    )}

                    <div className="space-y-2">
                      {matchedItems.map((item) => (
                        <div
                          key={item.link}
                          className="rounded-xl border border-border bg-card px-4 py-3"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={
                                    item.isAdit
                                      ? 'inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground'
                                      : 'inline-flex items-center rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary'
                                  }
                                >
                                  {item.isAdit ? 'ADIT / Anexo' : 'BG principal'}
                                </span>
                                {item.number && (
                                  <span className="text-[11px] text-muted-foreground">Nº {item.number}</span>
                                )}
                              </div>

                              <p className="mt-2 whitespace-normal break-words text-sm font-medium leading-snug text-foreground">
                                {item.title}
                              </p>
                            </div>

                            <div className="shrink-0 flex flex-col gap-2">
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleDirectDownload(item)}
                                disabled={downloadingLink === item.link}
                                 className="h-9 btn-download"
                              >
                                {downloadingLink === item.link ? (
                                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                ) : (
                                  <Download className="w-4 h-4 mr-2" />
                                )}
                                Baixar PDF
                              </Button>
                              {whatsappOn && (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleSendWhatsApp(item)}
                                disabled={sendingWhatsAppLink === item.link}
                                className="h-9"
                              >
                                {sendingWhatsAppLink === item.link ? (
                                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                ) : (
                                  <MessageCircle className="w-4 h-4 mr-2" />
                                )}
                                WhatsApp
                              </Button>
                              )}
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleSendEmail(item)}
                                disabled={sendingEmailLink === item.link}
                                className="h-9"
                              >
                                {sendingEmailLink === item.link ? (
                                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                                ) : (
                                  <Mail className="w-4 h-4 mr-2" />
                                )}
                                E-mail
                              </Button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-center gap-2">
                    <span className="status-badge status-pending">
                      <Clock className="w-4 h-4" />
                      Ainda não publicado
                    </span>
                  </div>
                  
                  <p className="text-center text-sm text-muted-foreground">
                    Nenhum documento foi encontrado para <span className="font-medium text-foreground">{selectedDateStr}</span>.
                  </p>
                </div>
              )}

              {/* Último BG disponível */}
              {result.lastBG && (
                <div className="pt-4 border-t border-border">
                  <Button
                    variant="outline"
                      onClick={() => handleDirectDownload(result.lastBG!)}
                    className="w-full btn-download-lg"
                      disabled={downloadingLink === result.lastBG.link}
                  >
                      {downloadingLink === result.lastBG.link ? (
                        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                      ) : (
                        <FileText className="w-4 h-4 mr-2" />
                      )}
                      Baixar Último BG ({result.lastBG.date})
                  </Button>
                </div>
              )}

              {/* Info de itens encontrados */}
              <p className="text-xs text-center text-muted-foreground pt-2">
                {result.items.length} item(s) encontrado(s) na página
              </p>
            </>
          ) : (
            <div className="flex flex-col items-center gap-3 py-4">
              <XCircle className="w-12 h-12 text-destructive" />
              <p className="text-center text-destructive font-medium">Erro ao verificar</p>
              <p className="text-center text-sm text-muted-foreground">{result.error}</p>
            </div>
          )}
        </div>
      )}

    </div>
  );
}
