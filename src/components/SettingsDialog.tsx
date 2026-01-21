import { useState } from 'react';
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
import { Label } from '@/components/ui/label';
import { toast } from 'sonner';

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentUrl: string;
  onSave: (url: string) => void;
}

export function SettingsDialog({ open, onOpenChange, currentUrl, onSave }: SettingsDialogProps) {
  const [url, setUrl] = useState(currentUrl);

  const handleSave = () => {
    if (!url.trim()) {
      toast.error('URL inválida', {
        description: 'Informe a URL da página de BGs'
      });
      return;
    }

    try {
      new URL(url);
    } catch {
      toast.error('URL inválida', {
        description: 'A URL informada não é válida'
      });
      return;
    }

    onSave(url.trim());
    onOpenChange(false);
    toast.success('Configurações salvas');
  };

  const handleReset = () => {
    const defaultUrl = 'https://www.pm.pa.gov.br/bg-e-adit/category/2154-janeiro.html';
    setUrl(defaultUrl);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Configurações</DialogTitle>
          <DialogDescription>
            Configure a URL da página de Boletins Gerais para verificação.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-4">
          <div className="space-y-2">
            <Label htmlFor="bg-url">URL da Página de BGs</Label>
            <Input
              id="bg-url"
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://www.pm.pa.gov.br/bg-e-adit/category/..."
              className="font-mono text-sm"
            />
            <p className="text-xs text-muted-foreground">
              Informe a URL da página do mês atual no site da PMPA.
            </p>
          </div>

          <div className="bg-muted/50 rounded-lg p-3 text-xs text-muted-foreground space-y-1">
            <p><strong>Dica:</strong> A URL geralmente segue o padrão:</p>
            <code className="block bg-muted px-2 py-1 rounded text-xs break-all">
              https://www.pm.pa.gov.br/bg-e-adit/category/XXXX-mes.html
            </code>
            <p className="pt-1">Onde XXXX é o ID da categoria e "mes" é o nome do mês em português.</p>
          </div>
        </div>

        <DialogFooter className="flex-col sm:flex-row gap-2">
          <Button variant="outline" onClick={handleReset} className="w-full sm:w-auto">
            Restaurar Padrão
          </Button>
          <Button onClick={handleSave} className="w-full sm:w-auto">
            Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
