# Combos no catálogo · candidato privado

O gerente edita uma oferta em Mais → Link do catálogo → Combos. A oferta começa privada. Cada versão tem preço em centavos e de dois a oito produtos distintos em unidades, de 1 a 99 por produto. O primeiro recorte exige produtos avulsos marcados e de venda direta, sem receitas. Fardos avulsos consomem as mesmas unidades. Ocultar um componente também oculta a oferta. A opção de foto usa miniatura JPEG. Sem ela, as fotos aparecem lado a lado.

1. Guardar definições separadas do estado da loja. Serializar edição e criação na RPC com revisão otimista. A edição muda o identificador público da oferta para invalidar sacolas antigas.
2. Aplicar os filtros atuais antes de montar a vitrine. Calcular o menor quociente inteiro de saldo livre e consumo. Somar o consumo por produto para reservar na fila existente, inclusive com avulsos.
3. Congelar as linhas do pedido no servidor. Ratear o preço em centavos pelas unidades com distribuição do resto. Conservar a identificação do combo nos itens e calcular custo pelo fluxo de baixa existente na confirmação. Nunca lançar receita adicional pelo agrupamento.
4. Verificar em banco descartável e telas móveis. Antes de liberar, testar dois caixas simultâneos, relatórios, pagamentos, estorno, sincronização e rejeição por clientes antigos. Exigir aceite explícito para migração e publicação.
5. Preparar RPC compatível, depois PDV em todos os caixas, Edge e vitrine, com ofertas desligadas. Para reverter, desativar ofertas, drenar pedidos reservados com PDV compatível, restaurar aplicações anteriores e manter tabelas e histórico. Reverter a função em transação apenas após conferir que nenhuma migração posterior depende dela.

## Revisão antes de produção

O pedido pendente com combo vence após 60 minutos de criação, na versão candidata. Durante atendimento vale o prazo da posse renovável. A limpeza é sob demanda ao consultar catálogo/fila, assumir ou reenviar. Pedidos mistos vencem por inteiro. A expiração foi testada com passagem simulada de 61 minutos. Alterar ou desativar um combo cria outra versão sem reescrever pedidos anteriores. A margem do cadastro usa o custo disponível no PDV. O histórico grava custo unitário na confirmação. O relatório bruto por versão não rateia descontos ou taxas do pedido.

Estorno validado em banco descartável para combos, avulsos e hambúrguer com pão, proteína e embalagem sob controle físico. O comando atual de exclusão de histórico não implementa estorno. Não o utilizar como substituto. Revisar compatibilidade de PDVs antigos, que poderiam ignorar o rateio. Confirmar carga das fotos e desempenho com muitos combos. Manter o candidato privado até completar essas verificações.

## Reproduzir

Com Node 24 e PGlite, apontar REI_PGLITE_MODULE para o caminho absoluto de dist/index.js e rodar `node --test tests/catalogo*.test.cjs`. Executar `python3 tests/combos-preview.py` na raiz para gerar ../combos.html e `python3 tests/combos-mobile.py` com Playwright e CHROMIUM_BIN. A prévia usa o editor, o cálculo de oferta e a vitrine com dados em memória e envio bloqueado. A simulação do caixa usa a rotina real de montagem, extração da matemática de fechamento e escrita simulada no PostgreSQL local.

## Integração de 28/12

Base 7b1147a (0.1.33, PRs 93–96). Candidato anterior b737d85. Sem alteração no encerramento do pedido do cliente, sem envio e sem publicação. Conferida a função rei-catalogo-pedidos v12 ativa no projeto etzbidgbyntiidtsarln. Os números de versão de migrações antigos do projeto diferem dos prefixos dos arquivos. Não executar push automático de todas as migrações.

O gerente abre Histórico → Ver → Estornar venda. A operação é integral. Confere sessão e revisão, bloqueia estado e venda, compara as baixas persistidas com a reserva original e registra em app_internal.rei_estornos_combo o documento integral, operador, data, total e quantidades. A sincronização recebe a mesma marca de remoção usada pelo histórico. Uma nova tentativa consulta o registro anterior sem repor de novo. O caixa recalcula a competência da venda. Não há pagamento de saída, estorno bancário, devolução automática ao cliente ou exclusão do original arquivado. O estorno entre competências fica bloqueado.

O teste de estorno usa a Edge local, a composição do carrinho e o cálculo real do PDV, baixa de estoque, gravação de estado e histórico, confirmação e caixa. A sessão é simulada. O teste móvel abre os controles reais de Histórico e detalhes em página isolada, com adaptador para o PostgreSQL local. Não cobre autenticação física nem todos os cliques do checkout. Dois combos a R$ 8,01 e um avulso de R$ 5,00, custo acumulado de R$ 10,00. Após mudar para outra receita de R$ 15,00, o estorno devolve 2 gelos e 3 guaranás e retira R$ 21,02 do caixa. Testes negativos incluem anônimo, atendente, revisão vencida, reserva incompatível, falha forçada durante gravação, repetição e reenvio de histórico obsoleto.

Executar tests/combos-estorno.test.cjs com REI_PGLITE_MODULE e REI_BROWSER=chromium ou webkit e a variável CHROMIUM_BIN ou WEBKIT_BIN correspondente. Executar também tests/catalogo_mobile.py. Nada exige acesso a vendas reais.

## Condições de liberação e reversão

1. Antes do merge, confirmar o bloqueio entre meses e a declaração de período aberto. Recusar contagem alterada, baixa estimada, falta de cadastro, divergência com a reserva ou ausência de baixa verificável. Não usar exclusão de histórico para contornar uma recusa. Manter todos os caixas atualizados.
2. Em cópia descartável da estrutura atual, conferir permissões, dependências, políticas e ordem das funções. Verificar que public.rei_catalogo_fila(text,jsonb) é a implementação em uso e que não há versão posterior conflitante. Ensaiar restauração com a versão real das funções. Capturar backup das definições e registro dos identificadores dos deployments anteriores.
3. Só após aceite e resolução dos riscos, aplicar individualmente 20261223000000_rei_combos.sql e 20261228010000_rei_estorno_combo.sql. A primeira move a função atual para o esquema privado e recria o ponto de entrada, preservando as rotinas anteriores. A segunda acrescenta livro privado, proteção de histórico e RPC de gerente. São transacionais e não reescrevem vendas preexistentes. A troca de função exige janela monitorada. Conferir privilégios e disponibilidade da fila por leitura.
4. Atualizar PDV com suporte a versaoCombo, depois Edge e por último os arquivos do catálogo. Não ativar oferta real como teste. Verificar versões e cache do aplicativo, HTML, JS e saúde da fila. Não publicar se o cliente antigo puder assumir combo. O bloqueio é compatibilidade de protocolo e não substitui autenticação.
5. Em falha, interromper novas ofertas e manter a fila e os caixas compatíveis para drenar as pendências. Reverter a vitrine primeiro e a Edge depois. Enquanto houver vendas com combo, manter a leitura e o estorno compatíveis. Preservar o livro, as proteções, histórico e versões. Não desfazer baixas com scripts ou restaurar cópia antiga sobre transações recentes. Antes da primeira oferta, a função anterior pode ser restaurada em transação renomeando o wrapper e devolvendo app_internal.rei_catalogo_sem_combos ao nome e esquema originais após verificar dependências. Não remover tabelas.

## Revisão da cesta mista e do caixa

A embalagem e a proteína entram pelas baixas físicas originais. A função não consulta a receita nova. Confere reserva, tipo, identificador, quantidade e contagem do ingrediente. A atualização de produtos, pães e ingredientes ocorre na mesma transação do registro privado e da revisão do histórico. Estoques estimados e mudanças de contagem exigem conferência e não são alterados. O estorno do combo não substitui os controles de pedidos comuns.

No ensaio, a cesta de R$ 21,02 recebeu um hambúrguer de R$ 20,00. Após a troca do preço do hambúrguer para R$ 35 e da receita e do combo, a reversão integral foi de R$ 41,02. Custo original de R$ 14. Voltaram dois gelos, três guaranás, um pão, uma carne, um ovo e uma embalagem. A segunda chamada apenas recuperou o estorno. O produto e o ingrediente alheios ficaram intactos. Os testes também recusam caixa antigo, sessão sem privilégio, confirmação ausente, troca da contagem e datas de venda, finalização ou recebimento em outra competência.

O Caixa mensal usa datas de São Paulo. O código atual não oferece um indicador de fechamento fiscal nem um lançamento compensatório entre competências. A proteção proposta recusa qualquer outro mês, inclusive se ainda estiver em aberto. No mês atual exige declaração expressa do gerente sobre o período aberto. A declaração fica registrada e não substitui uma verificação fiscal automática. Cancelar se houver fechamento. Não há ajuste retroativo ou lançamento no mês atual para períodos anteriores.

As duas migrações fazem parte do mesmo candidato ainda não publicado. Usar somente a versão final e conferir as assinaturas antes de aplicar. Em ambiente que já tenha testado a migração anterior do estorno, recriar a base descartável para não manter uma assinatura antiga acessível.
