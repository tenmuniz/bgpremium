import { useEffect, useState } from 'react';
import { Loader2, Clock } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { supabase } from '@/integrations/supabase/client';

interface Schedule {
  interval_minutes: number;
  start_hour: number;
  end_hour: number;
  completed_date: string | null;
  whatsapp_enabled?: boolean;
}

export function ScheduleSettings({ open }: { open: boolean }) {
  const [s, setS] = useState<Schedule | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    supabase.functions
      .invoke('check-settings', { body: { action: 'get' } })
      .then(({ data, error }) => {
        if (error) return toast.error('Erro ao carregar horário das verificações');
        setS((data as { settings: Schedule }).settings);
      });
  }, [open]);

  const save = async () => {
    if (!s) return;
    if (s.end_hour <= s.start_hour) return toast.error('O horário final deve ser maior que o inicial');
    setSaving(true);
    const { data, error } = await supabase.functions.invoke('check-settings', {
      body: { action: 'save', ...s },
    });
    setSaving(false);
    if (error || (data as { error?: string })?.error) return toast.error('Falha ao salvar');
    toast.success('Agendamento atualizado');
  };

  // Liga/desliga o envio do BG pelo WhatsApp (automático e botões do painel).
  // Desligado, o BG sai só por e-mail; contatos e configuração ficam guardados.
  const toggleWhatsApp = async (enabled: boolean) => {
    if (!s) return;
    const prev = s.whatsapp_enabled;
    setS({ ...s, whatsapp_enabled: enabled });
    const { data, error } = await supabase.functions.invoke('check-settings', {
      body: { action: 'whatsapp', enabled },
    });
    if (error || (data as { error?: string })?.error) {
      setS({ ...s, whatsapp_enabled: prev });
      return toast.error('Falha ao mudar o WhatsApp');
    }
    toast.success(enabled ? 'WhatsApp ligado: o BG volta a sair por WhatsApp e e-mail' : 'WhatsApp desligado: o BG sai só por e-mail', {
      description: 'Reabra o app para atualizar os botões da tela inicial.',
    });
  };

  const num = (k: keyof Schedule, v: string) => s && setS({ ...s, [k]: Number(v) });

  return (
    <div className="rounded-lg border border-border/60 p-4 space-y-3">
      <div className="flex items-center gap-2">
        <Clock className="w-4 h-4 text-muted-foreground" />
        <p className="text-sm font-medium">Verificação automática</p>
      </div>
      {!s ? (
        <div className="flex justify-center py-2"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></div>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            <label className="text-xs text-muted-foreground space-y-1">
              <span>A cada (min)</span>
              <Input type="number" min={5} max={60} value={s.interval_minutes} onChange={(e) => num('interval_minutes', e.target.value)} />
            </label>
            <label className="text-xs text-muted-foreground space-y-1">
              <span>Das (h)</span>
              <Input type="number" min={0} max={23} value={s.start_hour} onChange={(e) => num('start_hour', e.target.value)} />
            </label>
            <label className="text-xs text-muted-foreground space-y-1">
              <span>Até (h)</span>
              <Input type="number" min={1} max={24} value={s.end_hour} onChange={(e) => num('end_hour', e.target.value)} />
            </label>
          </div>
          <p className="text-xs text-muted-foreground">
            Dias úteis, a partir do horário "Das" e seguindo até 3h da madrugada (o BG às vezes sai depois da meia-noite). Para sozinho 30 min após entregar o BG da noite.
          </p>
          <label className="flex items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-2">
            <span className="text-sm">
              Enviar também por WhatsApp
              <span className="block text-xs text-muted-foreground">
                {s.whatsapp_enabled ? 'Ligado: WhatsApp e e-mail.' : 'Desligado: o BG sai só por e-mail.'}
              </span>
            </span>
            <Switch checked={s.whatsapp_enabled === true} onCheckedChange={toggleWhatsApp} />
          </label>
          <Button size="sm" onClick={save} disabled={saving} className="w-full">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />} Salvar agendamento
          </Button>
        </>
      )}
    </div>
  );
}
