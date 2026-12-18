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

## Contas, cobrança por trabalho, Pix e painel do desenvolvedor

1. **Firebase:** em console.firebase.google.com crie um projeto, ative *Authentication > E-mail/senha*. Em *Configurações do projeto > Geral* copie `apiKey`, `authDomain`, `projectId` e `appId` (vão no objeto `FB` do `index.html`). Em *Authentication > Configurações > Domínios autorizados* adicione `maxsilva2000.github.io`.
2. **Conta de serviço (para resetar senha e excluir aluno):** *Configurações do projeto > Contas de serviço > Gerar nova chave privada*. O arquivo JSON inteiro vai no segredo `FIREBASE_SA` (nunca no site nem no GitHub).
3. **Mercado Pago:** em mercadopago.com.br/developers crie uma aplicação e copie o *Access Token de produção*. O Pix é criado pela API, com QR Code exclusivo de cada aluno; por isso a confirmação é automática. Link ou QR estático de pagamento NÃO confirma sozinho.
4. **Banco:** `npx wrangler kv namespace create DB` e cole o id no `[[kv_namespaces]]` (binding `DB`).
5. **Variáveis** em `[vars]` do `wrangler.toml`: `FIREBASE_PROJECT_ID`, `ADMIN_EMAILS` (seu e-mail), `DEFAULT_PASSWORD` (senha padrão do reset) e, se quiser mudar os preços, `PRICES = '{"tcc":590,"estagio":290,"portfolio":290,"extensao":250}'`.
6. **Segredos:** `npx wrangler secret put MP_ACCESS_TOKEN` e `npx wrangler secret put FIREBASE_SA`, depois `npx wrangler deploy`.
7. No `index.html` preencha `API_URL` e `FB` e envie ao GitHub.
8. **Importante:** crie a SUA conta de administrador primeiro e confirme o e-mail pelo link que o Firebase envia. O painel só abre para e-mail da lista `ADMIN_EMAILS` com e-mail verificado.

Como funciona: o aluno cria conta, escolhe o tipo, paga o Pix e o crédito é liberado sozinho (pelo aviso do Mercado Pago e também conferindo na tela). O servidor sempre confere o pagamento direto no Mercado Pago e o valor. Cada trabalho usa 1 crédito e permite refazer seções sem novo custo (até 40 chamadas em 6 horas). Reset de senha: vai para `DEFAULT_PASSWORD` e o aluno é obrigado a criar outra ao entrar. Troque `DEFAULT_PASSWORD` de tempos em tempos.
Limite conhecido: o KV do Cloudflare não é atômico; para volume alto, migrar os créditos para Durable Objects.
