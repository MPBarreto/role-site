# Matchie — Site

Site do Matchie em Vite: conecte-se com pessoas que vão ao mesmo evento e comece a conversa antes dele.

## Estrutura

- Hero com proposta de valor B2B
- Dor orientada à solução
- Solução e jornada: evento → ingresso → pessoas → match → conversa → check-in
- Benefícios para casa e público
- Eventos públicos, páginas indexáveis por evento e sitemap dinâmico via RPC Supabase; sem feed disponível, a home mostra um estado vazio sem inventar eventos
- CTA para App Store / Google Play
- FAQ
- Footer e WhatsApp protegido por endpoint server-side

## Rodar localmente

```bash
npm install
npm run dev
```

Abra o endereço mostrado pelo Vite, normalmente `http://localhost:5173`.

Para gerar a versão de produção, use `npm run build`; os arquivos ficam em `dist/`. `npm run preview` abre essa versão localmente.

O Vite executa localmente as rotas de catálogo, detalhe, cotação, cadastro, login e checkout. Configure as credenciais públicas do projeto Supabase de staging e a chave pública Stripe de teste no `.env.local`:

```env
VITE_PUBLIC_SUPABASE_URL=https://seu-projeto.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sua-chave-publishable
VITE_STRIPE_PUBLISHABLE_KEY=pk_test_...
```

Esses nomes são aceitos localmente e nas funções. O site nunca recebe chaves secretas do Supabase ou da Stripe; o checkout web local/Preview só inicia com uma Stripe publishable key `pk_test_`. Cadastre os domínios locais e publicados como Redirect URLs no Supabase Auth para recuperação de senha. As demais rotas `/api/*` continuam como Vercel Functions. Para validar localmente endpoints como contato e WhatsApp, use `vercel dev` com as variáveis de desenvolvimento configuradas.

## Configuração das lojas

O badge do Google Play já aponta para a página oficial do Matchie. Configure `VITE_GOOGLE_PLAY_URL` no `.env` local (ignorado pelo Git) ou nos ambientes Preview/Production da Vercel apenas se precisar substituir esse destino. Para a App Store, configure a URL oficial para ativar o link:

```env
VITE_APP_STORE_URL=https://apps.apple.com/...
```

Os controles continuam independentes: defina `VITE_SHOW_APP_STORE_BADGE=false` ou `VITE_SHOW_GOOGLE_PLAY_BADGE=false` para ocultar uma loja. Nunca versione o arquivo `.env`; use as variáveis de ambiente da Vercel para os deploys.

## Analytics e anúncios

Configure os IDs públicos no `.env.local` ou nos ambientes Preview/Production da Vercel:

```env
VITE_GA4_MEASUREMENT_ID=G-XXXXXXXXXX
VITE_GTM_ID=
VITE_META_PIXEL_ID=123456789012345
```

- Use `VITE_GA4_MEASUREMENT_ID` para instalar o Google Analytics 4 diretamente **ou** `VITE_GTM_ID` para um container do Google Tag Manager. Não preencha os dois; o GTM tem precedência no código.
- O Meta Pixel é carregado diretamente com `VITE_META_PIXEL_ID`. Se o pixel estiver dentro do GTM, deixe essa variável vazia para evitar eventos duplicados.
- O GA4 ou o GTM carrega para medição de audiência sem aguardar uma escolha do visitante. No GTM, mantenha `analytics_storage` como concedido e os consentimentos de publicidade (`ad_storage`, `ad_user_data`, `ad_personalization`) negados até a autorização de marketing.
- Tags não Google, como o Meta Pixel instalado pelo GTM, não respeitam automaticamente os estados do Google Consent Mode. Configure essas tags no GTM para exigir consentimento adicional `ad_storage`; sem essa regra, a escolha de marketing do site não as bloqueia.
- Sem IDs configurados, nenhuma tag ou aviso de cookies opcionais é carregado.
- Os IDs `VITE_*` são incorporados ao JavaScript público e não são segredos. A Política de Privacidade descreve medição de audiência sempre ativa e marketing opcional.

O visitante pode aceitar, recusar ou alterar a preferência de marketing no rodapé. A escolha fica no navegador; analytics permanece ativo quando configurado.

## Próximos eventos

Configure no ambiente server-side de produção:

- `SUPABASE_URL`: URL do projeto Supabase.
- `SUPABASE_PUBLISHABLE_KEY`: chave publishable do projeto.

A rota `/api/events` consulta as RPCs públicas `search_public_event_directory` e `search_public_event_share_directory` para combinar preço, capa e URL de compartilhamento. Ela não consulta tabelas diretamente nem expõe contagens sociais. Sem configuração ou quando a origem estiver indisponível, o site mostra um estado vazio sem eventos fictícios.

### Páginas públicas de eventos e indexação

- `/events` lista os eventos publicados e futuros com HTML renderizado no servidor; `/eventos` redireciona para a rota canônica.
- `/events/{public_share_code}/{slug}` serve a página pública de cada evento, com canonical, Open Graph e dados estruturados `Event`. A página mostra lotes, disponibilidade, quantidade e total consultado pela RPC pública `quote_event_order`.
- A home e a página `/events/:shareCode/:slug` abrem login/cadastro em um modal de até 430 px. Entrar, criar conta e validar o OTP acontecem sem mudar a URL da página atual. Ao iniciar uma compra, a seleção é preservada; depois da autenticação, o usuário segue para `/checkout`, que identifica a sessão e pede os dados do titular somente se faltarem. O checkout usa o Supabase Auth no site e chama a Edge Function canônica `event-checkout` para validar, reservar e criar o PaymentIntent direto na conta Stripe Connect do produtor.
- O site não cria pedidos, reservas, taxas ou pagamentos paralelos. A confirmação consulta `get_my_event_order`; a emissão e o acesso aos QR codes usam `get_my_event_tickets` e `issue_member_event_ticket_qr`, as mesmas RPCs do app.
- `/checkout/return` exibe estados pendentes, recusados, cancelados ou expirados e só mostra compra confirmada após o backend indicar pagamento aprovado e pelo menos um ingresso válido. `/tickets` permite acessar os ingressos e QR codes pelo navegador; instalar o aplicativo é opcional.
- O checkout web local e Preview aceita apenas Stripe test mode. Não publique este fluxo em produção sem autorização e sem revisar a ativação de pagamentos live.
- `/api/event-quote` aceita somente requisições same-origin, valida o carrinho e devolve um orçamento indicativo sem dados de vendedor ou pagamento. O backend recalcula os valores no checkout.
- `/sitemap.xml` gera um índice com as páginas fixas e lotes de URLs de eventos publicados e futuros. O `robots.txt` aponta para esse sitemap e permite o acesso do OAI-SearchBot às páginas públicas.
- As funções usam apenas `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` (ou os equivalentes `EXPO_PUBLIC_*`) e as RPCs públicas. Não configure a chave `service_role` no site.
- As RPCs `get_public_event_share_page` e `search_public_event_share_directory` precisam estar implantadas no projeto Supabase selecionado. O site usa temporariamente Role-Staging; antes de trocar para Role-Producao, aplique as migrações públicas de compartilhamento e diretório de eventos nesse projeto.

## WhatsApp protegido

O número **não fica no HTML nem no JavaScript público**. O fluxo é:

1. `/api/contact-token` gera um token HMAC temporário.
2. O botão envia um POST para `/api/contact`.
3. O servidor valida token, idade mínima, honeypot, origem e um rate limit básico.
4. Só então monta e devolve a URL do WhatsApp.

Variáveis necessárias:

```env
CONTACT_SECRET=uma-chave-longa-e-aleatoria
WHATSAPP_NUMBER=5511999999999
WHATSAPP_MESSAGE=Olá! Quero saber como levar o Matchie para minha casa de eventos.
```

As rotas protegidas validam o host de `Origin` contra o host encaminhado pela requisição, acompanhando os domínios configurados no Vercel sem depender de um `SITE_HOST` fixo.

## E-mail de suporte protegido

Configure `EMAIL_SUPORTE` e `CONTACT_SECRET` como variáveis **server-only** em Production. Configure os dois também em Preview se quiser testar o fluxo em prévias. Não use o prefixo `VITE_`: o endereço é entregue pela função `/api/support-email` apenas após a interação do visitante, token assinado, verificação de origem e limites básicos de tentativas. As páginas legais não incluem o endereço no HTML inicial nem o carregam automaticamente.

## Antes de publicar

- Inserir a URL oficial da App Store em `.env.local` quando estiver disponível. O Google Play já tem destino padrão no código.
- Configurar as variáveis do WhatsApp e do Supabase no ambiente server-side.
- Substituir as páginas legais provisórias pelo texto jurídico aprovado.

## Design tokens principais

- Midnight: `#09070D`
- Matchie Pink: `#FF2B8A`
- Afterglow Coral: `#FF5F74`
- Electric Violet: `#8A4DFF`
- Off White: `#F7F5F8`
- Signal Lime: `#B8FF3D`
- Tipografia: Inter/system sans

A logo, o ícone, o manifesto e os arquivos de SEO ficam em `public/`; os arquivos públicos mantêm seus caminhos no site publicado.
