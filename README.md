# bg facil - tentativa de notificações ML

Criar uma aplicação web simples (MVP funcional) para verificação do Boletim Geral (BG) da PMPA. Objetivo: reduzir navegação manual. Funcionalidades: 1) Botão principal 'Verificar BG de hoje' que faz requisição HTTP GET à página do mês atual de BGs (URL base configurável, ex.: https://www.pm.pa.gov.br/bg-e-adit/category/2154-janeiro.html). 2) O sistema lê o HTML retornado, extrai a lista de títulos dos BGs (ex.: 'BG N.º 12, de 20 JAN 2026' e 'ADIT. BG N.º ...'). 3) Lógica de detecção: identificar se existe item contendo a data atual (DD + mês em JAN/FEV/... + AAAA). Ignorar itens 'ADIT.' por padrão, mas permitir opção de incluir. 4) Respostas possíveis: 'Ainda não publicado' ou 'Publicado — BG N.º X (data)'. 5) Quando publicado, exibir botão 'Abrir BG de hoje' que redireciona para a página do arquivo do BG (ex.: /bg-e-adit/file/ID-bg-n-...html). 6) Botão opcional 'Abrir último BG disponível' que abre o item mais recente da lista. Login: não gerenciar credenciais; usar sessão do navegador do usuário (se não logado, o site solicitará login normalmente). Design: tela única, limpa, foco funcional, botões grandes, layout responsivo para celular. Configurações: permitir editar URLs por mês/ano e formato de data. Backend simples para fetch e parsing de HTML; sem banco de dados inicialmente. Mensagens claras em PT-BR. Segurança: sem armazenamento de senha. Entregar pronto para uso pessoal.

This project was built with [Lovable](https://lovable.dev).

**Live app**: https://bgpremium.lovable.app

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/dd37e465-2b15-4b1b-824b-8f06716ca081).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```
