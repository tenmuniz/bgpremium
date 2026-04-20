import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface Recipient {
  id: string;
  name: string;
  phone: string;
  active: boolean;
}

const sanitizePhone = (raw: string) => raw.replace(/\D+/g, '');
const formatPhoneDisplay = (p: string) => {
  if (!/^\d{10,15}$/.test(p)) return p;
  if (p.length >= 12) {
    const cc = p.slice(0, p.length - 11);
    const ddd = p.slice(-11, -9);
    const a = p.slice(-9, -4);
    const b = p.slice(-4);
    return `+${cc} ${ddd} ${a}-${b}`;
  }
  return p;
};

export function SettingsDialog({ open, onOpenChange }: SettingsDialogProps) {
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadRecipients = async () => {
    setLoadingList(true);
    try {
      const { data, error } = await supabase.functions.invoke('whatsapp-recipients', {
        method: 'GET',
      });
      if (error) throw error;
      setRecipients((data as { recipients: Recipient[] })?.recipients ?? []);
    } catch (e) {
      toast.error('Erro ao carregar destinatários');
      console.error(e);
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    if (open) loadRecipients();
  }, [open]);

  const handleAdd = async () => {
    const phone = sanitizePhone(newPhone);
    if (!newName.trim()) {
      toast.error('Informe um nome');
      return;
    }
    if (!/^\d{10,15}$/.test(phone)) {
      toast.error('Telefone inválido', { description: 'Use DDI + DDD + número, ex.: 5591999999999' });
      return;
    }
    setAdding(true);
    try {
      const { data, error } = await supabase.functions.invoke('whatsapp-recipients', {
        body: { action: 'create', name: newName.trim(), phone },
      });
      if (error) throw error;
      const r = data as { recipient?: Recipient; error?: string };
      if (r.error) throw new Error(r.error);
      setRecipients((prev) => [...prev, r.recipient!]);
      setNewName('');
      setNewPhone('');
      toast.success('Destinatário adicionado');
    } catch (e) {
      toast.error('Falha ao adicionar', {
        description: e instanceof Error ? e.message : 'Erro desconhecido',
      });
    } finally {
      setAdding(false);
    }
  };

  const handleToggle = async (id: string, active: boolean) => {
    setBusyId(id);
    try {
      const { error } = await supabase.functions.invoke('whatsapp-recipients', {
        body: { action: 'update', id, active },
      });
      if (error) throw error;
      setRecipients((prev) => prev.map((r) => (r.id === id ? { ...r, active } : r)));
    } catch (e) {
      toast.error('Falha ao atualizar');
      console.error(e);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    try {
      const { error } = await supabase.functions.invoke('whatsapp-recipients', {
        body: { action: 'delete', id },
      });
      if (error) throw error;
      setRecipients((prev) => prev.filter((r) => r.id !== id));
      toast.success('Destinatário removido');
    } catch (e) {
      toast.error('Falha ao remover');
      console.error(e);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Configurações</DialogTitle>
          <DialogDescription>
            Destinatários que receberão o BG via WhatsApp.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-4">
          <div className="rounded-lg border border-border/60 p-4 space-y-3">
            <div>
              <p className="text-sm font-medium text-foreground">Destinatários WhatsApp</p>
              <p className="text-xs text-muted-foreground">
                Receberão o PDF do BG automaticamente. Formato: DDI + DDD + número (ex.: 5591999999999).
              </p>
            </div>

            <div className="grid grid-cols-[1fr_1fr_auto] gap-2">
              <Input
                placeholder="Nome"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                maxLength={100}
              />
              <Input
                placeholder="5591999999999"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                inputMode="numeric"
                maxLength={20}
              />
              <Button onClick={handleAdd} disabled={adding} size="sm">
                {adding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
              </Button>
            </div>

            <div className="space-y-2">
              {loadingList ? (
                <div className="flex justify-center py-4">
                  <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                </div>
              ) : recipients.length === 0 ? (
                <p className="text-xs text-muted-foreground italic text-center py-2">
                  Nenhum destinatário cadastrado.
                </p>
              ) : (
                recipients.map((r) => (
                  <div
                    key={r.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-border/40 px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium truncate">{r.name}</p>
                      <p className="text-xs text-muted-foreground">{formatPhoneDisplay(r.phone)}</p>
                    </div>
                    <Switch
                      checked={r.active}
                      disabled={busyId === r.id}
                      onCheckedChange={(v) => handleToggle(r.id, v)}
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-destructive hover:text-destructive"
                      disabled={busyId === r.id}
                      onClick={() => handleDelete(r.id)}
                    >
                      {busyId === r.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Trash2 className="w-4 h-4" />
                      )}
                    </Button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} className="w-full sm:w-auto">
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
