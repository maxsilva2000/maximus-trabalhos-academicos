# Servidor do gerador (gratuito)

O site no GitHub Pages não guarda chaves de IA. Este Worker da Cloudflare (plano grátis, sem cartão) recebe o pedido, tenta as IAs gratuitas em ordem e devolve o texto.

Ordem padrão: Gemini, Groq, OpenRouter. Se uma estourar o limite, passa para a próxima. Mistral e Cerebras são opcionais.

## 1. Pegar as chaves gratuitas
- Gemini: aistudio.google.com, "Get API key".
- Groq: console.groq.com, "API Keys".
- OpenRouter: openrouter.ai, "Keys".
Atenção: no plano gratuito do Gemini o Google pode usar o conteúdo enviado para melhorar produtos. Por isso o app orienta o aluno a não colocar nomes de crianças nem dados pessoais nas anotações.

## 2. Publicar o Worker (no computador)
```
cd worker
npx wrangler login
npx wrangler deploy
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put GROQ_API_KEY
npx wrangler secret put OPENROUTER_API_KEY
npx wrangler secret put ACCESS_CODES      # ex.: aluno01,aluno02,turma-2027
```
O deploy mostra o endereço, algo como `https://maximus-gerador.SEU-USUARIO.workers.dev`.

## 3. Ligar o site ao Worker
No `index.html`, troque `const API_URL='';` por `const API_URL='https://maximus-gerador.SEU-USUARIO.workers.dev';` e envie para o GitHub.

## Ajustes
- `PROVIDERS` em `wrangler.toml` muda a ordem ou desliga uma IA.
- Os nomes dos modelos mudam com frequência. Para trocar sem mexer no código: `GEMINI_MODEL`, `GROQ_MODEL`, `OPENROUTER_MODEL`, `MISTRAL_MODEL`, `CEREBRAS_MODEL`.
- Limite diário por código: crie um KV chamado QUOTA (comentado no `wrangler.toml`) e ajuste `DAILY_LIMIT`.
- Limites gratuitos mudam. Confira nas páginas de cada provedor antes de divulgar o app.

## Contas, cobrança por trabalho e Pix (Mercado Pago)

1. **Firebase (login):** em console.firebase.google.com crie um projeto, ative *Authentication > E-mail/senha* e, em *Configurações do projeto*, copie `apiKey`, `authDomain`, `projectId` e `appId`. Em *Authentication > Configurações > Domínios autorizados*, adicione `maxsilva2000.github.io`.
2. **Mercado Pago:** em mercadopago.com.br/developers crie uma aplicação e copie o *Access Token de produção* (cadastre sua chave Pix na conta).
3. **Banco do Worker:** `npx wrangler kv namespace create DB`, e cole o id no bloco `[[kv_namespaces]]` do `wrangler.toml` (binding `DB`).
4. **Variáveis** em `[vars]`: `FIREBASE_PROJECT_ID`, `PRICE_BRL` (ex.: "29.90") e `ADMIN_EMAILS` (seu e-mail: uso ilimitado, sem pagar).
5. `npx wrangler secret put MP_ACCESS_TOKEN` e `npx wrangler deploy`.
6. No `index.html`, preencha `API_URL` e o objeto `FB` e envie ao GitHub.

Como funciona: o aluno cria conta, paga o Pix, e o servidor confere o pagamento direto no Mercado Pago antes de liberar 1 crédito. Cada trabalho usa 1 crédito e permite refazer seções sem novo custo (até 30 chamadas em 6 horas). Os limites ficam no servidor, não no site.
Limite conhecido: o KV do Cloudflare não é atômico; para volume alto, migrar os créditos para Durable Objects.
