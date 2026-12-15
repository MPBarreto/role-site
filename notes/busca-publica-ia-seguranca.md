# Busca pública para IAs — segurança e limites (15/12/2026)

Escopo: `GET /api/public-events` + `llms.txt`, `openapi.json`,
`/.well-known/poppy.json` e `robots.txt`. Sem MCP nesta fase.

## O que já estava certo

- O site só chama projeções públicas (`search_public_event_directory`,
  `search_public_event_share_directory`, `get_public_event_share_page`,
  `get_public_event_detail`) com a chave publishable (anon). Nada de
  `service_role`, tabela base ou dado de participante/social.
- O banco já limita o tamanho da resposta: `limit` é clampado em 50 no
  diretório e 48 no share directory, dentro da própria RPC.
- Páginas de evento já têm schema.org `Event`, canonical, OG e escape de
  HTML; sitemap já existe; `robots.txt` já liberava o OAI-SearchBot.
- Cache de CDN já existia nas páginas (`s-maxage` + stale-while-revalidate).

## Riscos encontrados (antes desta mudança)

1. **N+1 na busca filtrada**: `/events` com cidade/data/categoria fazia
   1 RPC + até 24 `get_public_event_detail` (um por evento). Query strings
   variadas furam o cache de CDN, então cada variação custava até 25
   consultas. É o maior vetor de amplificação do site hoje.
2. **Sem timeout nas chamadas ao Supabase** em `event-share`, `events` e
   `sitemap`: uma RPC lenta segurava a função até o limite da Vercel.
3. **Sem rate limit** nas rotas públicas de leitura; os limitadores
   existentes (contato, lead) são em memória, por instância — servem para
   formulário, não como limite duro de API pública.
4. **`robots.txt` bloqueava `/api/` inteiro**, o que impediria crawlers de
   IA de usar a API pública mesmo com ela existindo.
5. **A RPC é chamável direto no Supabase** com a chave publishable (ela é
   pública por desenho e vai no app). Rate limit na Vercel protege a conta
   da Vercel e a UX, mas não é a fronteira de segurança do banco: quem
   protege o banco é a projeção estreita + clamp de `limit` + o
   `statement_timeout` do papel `anon` (3s por padrão no Supabase).

## Limites aplicados em `/api/public-events`

| Controle | Valor |
|---|---|
| RPCs por cache miss | no máximo 2, em paralelo, sem N+1 |
| Timeout por RPC | 2,5s (`AbortSignal.timeout`) |
| `limit` | padrão 20, máximo 50 |
| `offset` | máximo 10.000 |
| Texto (`q`, `city`) | máximo 120 caracteres |
| Categoria | enum fechado (9 valores) |
| Intervalo de datas | máximo 366 dias |
| Parâmetro desconhecido | 400 antes de qualquer consulta |
| Cache CDN | `s-maxage=120`, SWR 600s, stale-if-error 24h |
| Rate limit por IP (cache miss) | 60/min, best effort por instância, mapa limitado |
| Saída | allowlist de campos; descrição truncada em 500; URLs montadas no servidor a partir de UUID/share code validados |
| Erros | genéricos, `no-store`, sem corpo do upstream |

Timeout de 2,5s também aplicado às RPCs existentes de `event-share`,
`events` e `sitemap`.

## O que ainda precisa ser feito fora deste repo

1. **Vercel Firewall (dashboard)**: regra de rate limit em
   `/api/public-events` (sugestão inicial: 300 req/min por IP, ação 429) e
   observação de bots em `/events`. O limitador em código é só a segunda
   linha; o limite duro é o WAF, que roda antes da função.
2. **role-app (banco)**: incluir `public_share_code` e `cover_image_path`
   no retorno de `search_public_event_directory`. Isso elimina o N+1 da
   busca filtrada, o `findLowestPrice` da página do evento e a segunda RPC
   desta API — 1 consulta por busca em todos os caminhos. Na mesma
   migration: clamp de `offset` (hoje ilimitado no banco) e de tamanho de
   `p_search`/`p_city` dentro da RPC, já que ela é chamável direto.
3. **Evento de teste público**: em 15/12/2026 a listagem pública mostrava
   um "Evento teste" em Curitiba. Esconder eventos de teste da projeção
   pública antes de divulgar a API/`llms.txt`.
4. **Preço total**: `lowest_price_minor` é o menor preço listado ("a
   partir de"), não o total com taxas. Se a API for prometer preço total
   ou filtro por preço, isso precisa vir da cotação do backend
   (`quote_event_order`) numa projeção própria — não calcular taxa no site.

## Decisões conscientes

- CORS `*` em leitura pública sem credenciais: é o objetivo (qualquer IA
  ou site pode consultar). Nenhum dado pessoal trafega.
- Sem chave de API nesta fase: chave em API pública de leitura só adiciona
  fricção; abuso se controla com cache + WAF + limites no banco.
- `poppy.json` declara só `web` e `apis` (OpenAPI). Nada de MCP enquanto
  ele não existir.
