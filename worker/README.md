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
