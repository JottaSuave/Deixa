# DEIXA! — estrutura e publicação

## Arquivos

- `index.html`: estrutura da tela e carregamento dos recursos.
- `styles/`: seis folhas de estilo na ordem da cascata original.
- `js/app.js`: lógica da interface, rodadas, gravações, pontos e temas.
- `script-data.js`, `script-parser*.js`, `pdf-import.js`: dados e importação/parsing de roteiros.
- `tests/smoke.mjs`: teste automatizado sem dependências npm.

## Rodar localmente

Abra `index.html` no Chrome ou sirva esta pasta com `python -m http.server 8000` e acesse `http://localhost:8000`.

## Teste de fumaça

Com o Chrome instalado e Node.js recente, execute:

```sh
node tests/smoke.mjs
```

O teste abre a página por `file://`, verifica cartas, pontuação, loja, adaptação móvel e erros de console, e salva capturas em `tests/artifacts/after/`. Para testar um endereço HTTP local, defina `DEIXA_TEST_URL=http://localhost:8000/` antes do mesmo comando.

## Publicar

Envie as alterações ao branch principal do GitHub. O Render conectado ao repositório publica a nova versão automaticamente. Não há etapa de build nem dependências de runtime.

## Fontes locais

Space Grotesk, DM Sans e DM Mono são distribuídas localmente em WOFF2, com subconjunto latino e sem chamadas externas em tempo de execução. A origem dos arquivos é o CSS do Google Fonts (fonts.googleapis.com / fonts.gstatic.com); os avisos OFL 1.1 de cada família acompanham os arquivos em `assets/fonts/`.

- Space Grotesk: família oficial Google Fonts, peso 700.
- DM Sans: arquivo variável oficial, pesos 400–700.
- DM Mono: arquivos oficiais nos pesos 400 e 500; pesos intermediários/mais fortes usam o fallback e síntese de peso do navegador.

O pacote WOFF2 ocupa 79.580 bytes. As regras usam `font-display: swap` e stacks genéricas para manter uma sans-serif legível se o navegador bloquear os arquivos locais.


## Revisão do roteiro

A revisão pode ser aberta pelo menu principal para o baralho ativo ou pelo botão de lápis em cada baralho. As correções são guardadas em `deixa-script-edits` usando a identidade do baralho importado, sem misturar PDFs de mesmo nome. O botão “Restaurar roteiro original” pede confirmação e remove somente as correções daquele baralho.

## Pontos e fichas

O placar permanente é o total histórico em `deixa-earned-v1`. O saldo da loja é calculado como total ganho menos total gasto, em `deixa-spent-v1`. Acertos e bônus de gravação aumentam os dois; compras reduzem somente as fichas. Na primeira execução após esta atualização, se existir apenas `deixa-points-v1`, esse valor vira o total ganho com saldo gasto zero. A chave antiga é mantida para permitir rollback, mas o app não volta a escrevê-la. O tema desbloqueado e o tema em uso permanecem nas chaves já existentes.

## Tema Premium Noir

O tema Premium Noir custa 1.500 fichas. Ele usa superfícies escuras com textura de veludo simulada em CSS, detalhes em prata fosca, nomes de personagens em fonte serifada elegante e controles de áudio minimalistas sem borda. As ilustrações art déco ocupam apenas o bloco de imagem do cartão; cada fala recebe uma das nove artes pelo seu índice no roteiro. Os arquivos locais ficam em `assets/premium-noir/` e não geram chamadas externas.
A moldura externa envolve o painel de jogo; as molduras dos cartões são vetoriais (`noir-background-frame.svg` e `noir-card-frame.svg`), com quinas Art Déco fixas que preservam proporção no celular. As molduras ocupam apenas as bordas; o centro dos cartões permanece livre para leitura.
O painel do jogo usa a textura `noir-arena-marble.jpg`: mármore escuro com trama Art Déco em prata, aplicado apenas à arena e sombreado para preservar a leitura.

## Tema Ostensivo

O tema Ostensivo custa 2.000 fichas. A primeira fase visual usa base branca, acentos verdes e dourados, aquarela clara no painel de jogo e molduras Art Nouveau com conchas, corais e formas marinhas. Ornamentos Art Déco em dourado alto-relevo avançam das laterais para dentro da arena, preservando o centro para o jogo. Ilustrações, tipografia e ícones próprios ficam para uma fase posterior.
