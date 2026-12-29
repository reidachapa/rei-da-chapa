# Checkout do cardápio e conferência no PDV

## Contrato

O cardápio solicita modalidade, nome e telefone ao abrir Seus dados. Endereço e recebedor são exclusivos da entrega. A retirada usa o endereço público e o Maps configurados pelo gerente. A cotação é a do Motoboy. A cobrança exibida usa o recibo do servidor em centavos. Mudança de tarifa exige outro toque de confirmação. A ação anterior create segue disponível para compatibilidade durante a transição.

O navegador registra somente dois UUIDs aleatórios da tentativa em rei.checkout.v1 e coordena as abas pela Web Locks API. A chave de retomada entra na assinatura do pedido e fica no banco apenas como hash. O servidor limita a retomada a 60 minutos e retorna somente situação, referência, modalidade e totais. Nenhuma recuperação envia mensagem. Ao voltar, o cliente decide se quer continuar a conversa. Para fazer outro pedido, precisa confirmar que o anterior não será cancelado. Se a tentativa não chegou ao servidor, o cliente preenche de novo com os mesmos identificadores. O formulário não é persistido. Perfis diferentes, dados apagados e navegação privada encerrada não compartilham a referência. Sem armazenamento ou Web Locks, o envio falha antes da reserva.

O prazo de retomada não cancela pedidos nem altera a expiração de reservas. Para pedidos antigos ou encerrados, conferir a situação com a loja. O comprovante da tela recuperada não contém os itens ou o contato. O WhatsApp continua manual.

## Gerência

- Sessão de gerente verificada na Edge para receber ou renovar um pedido com contato. O caixa usa o token da sessão gerencial temporária e a mesma sessão na gravação com histórico. Um caixa antigo não recebe o contato.
- O gerente digita o número da conversa, indica se o telefone é compartilhado e confirma criar uma ficha ou vincular a ficha encontrada. O nome não é chave. Divergências de telefone, cadastros ambíguos e uso compartilhado bloqueiam a confirmação para revisão manual. Não há fila adicional de divergências.
- O trigger confere a identidade, o estado anterior e a ficha na transação que valida a posse. Só o comprador vira cliente. O número da rua fica no pedido. Para novas fichas, numero preserva compatibilidade com o PDV e codigoCliente guarda o código. Nenhum preenchimento retroativo.
- A auditoria do vínculo fica em app_internal. Não incluir formulários, números de telefone ou credenciais nos logs. A regra em vinculo.ts documenta e testa a decisão isolada. A autoridade da gravação é o trigger.

## Verificação local

Usar Node 24 e REI_PGLITE_MODULE apontando para o módulo do PGlite. Executar node --test com os arquivos afetados de tests. Em um cluster PostgreSQL descartável e exclusivo, com pg instalado, configurar PGHOST=127.0.0.1, PGUSER=teste, PGPORT e PGDATABASE=postgres. Executar REI_PG_DESCARTAVEL=1 node --test tests/checkout-postgres.test.cjs. A fixture cria um banco isolado. Descartar o cluster ao final.

A fixture usa as funções SQL de sessão do projeto, JWTs assinados localmente, dois usuários fictícios e duas conexões reais com pg_blocking_pids. Os adaptadores locais substituem o provedor de login e o transporte REST. Validar o ambiente hospedado e a política de retenção antes da ativação. O teste da virada injeta o instante somente na cópia descartável da função de estorno e compara estoque, estado, caixa, histórico, auditoria e vínculos.

Com Playwright Python e CHROMIUM_BIN e WEBKIT_BIN, executar tests/checkout_mobile.py, tests/checkout_abas.py, tests/checkout_caixa.py, tests/catalogo_mobile.py e tests/tutorial_retorno.py. As telas do caixa usam markup e handlers do PDV com adaptadores fictícios. tests/gravar_checkout.py gera a demonstração local de 30 segundos com Pillow e FFmpeg. O alcance da versão 2 do tutorial é separado da versão 1 da ciência de privacidade. Pular não solicita o MP4.

## Implantação condicionada a aprovação

1. Reproduzir em ambiente de homologação as permissões de sessão, o histórico separado e as políticas de acesso. Confirmar a política de retenção do contato, o tratamento de pedidos legados, a versão de caixa e o rollback. Conferir o bloqueio de acesso anônimo ao estado e o escopo da conta gerencial.
2. Aplicar checkout_privado e depois checkout_vinculo. A primeira migração move a fila anterior para app_internal e coloca uma função compatível no nome público. A segunda adiciona a auditoria e o trigger transacional. Ambas são transacionais e não reescrevem pedidos existentes. Conferir grants, presença do trigger e isolamento antes de habilitar checkout.
3. Atualizar a Edge e o caixa antes da interface pública. Verificar que gerente e atendente usam sessões distintas. Manter pedidos existentes e a ação legada durante a transição. Verificar HTML, JS, cache e MP4 por leitura.
4. Para recuar, retirar primeiro a interface pública nova e preservar o atendimento compatível até resolver as tentativas e pedidos em aberto. Depois reverter caixa e Edge. Manter tabelas e auditoria. Não retirar a proteção de vínculo com pedidos ativos. Se for preciso restaurar a função original, fazê-lo em janela controlada após conferir dependências, permissões e ausência de pendências. Ensaiar em ambiente descartável.

### Ensaio de transição sobre a base 76739fc

A Edge do rascunho dd197fb podia reservar sem guardar contato na fila v13. Usar o candidato corrigido em conjunto. A operação createCheckout é distinta da criação legada. A migração privada começa com a entrada nova fechada. A migração de vínculo só a libera na transação que instala a conferência. Se falhar, interromper a entrega e manter v13. Não editar migrações já aplicadas em outro ambiente.

Após aprovação e homologação, confirmar base e CI, recuperação do banco e ausência das duas migrações. Aplicar na ordem indicada acima. Conferir catálogo de permissões, trigger habilitado e service_role com BYPASSRLS. Depois Edge compatível, PDV atualizado nos caixas e por último catálogo. Manter create para avulsos e combos dos clientes anteriores. A versão antiga não deve tratar contatos. Conferir por metadados o SHA implantado e a versão ativa. Para smoke sem efeitos, conferir apenas HTML e JS estáticos por hash, HEAD do MP4 (video/mp4) e OPTIONS da Edge. Não consultar a fila nem chamar catalog, que pode processar expirações.

Para recuar, primeiro executar supabase/rollback/pausar_checkout.sql como administrador. O bloqueio exclusivo espera as criações em curso. Em timeout, não presumir pausa. Conferir o indicador antes de continuar. Retirar a entrada nova, mantendo Edge e PDV compatíveis inclusive para recuperação de resposta perdida. Resolver as pendências pelo fluxo habitual antes de voltar ao PDV anterior, mantendo a Edge compatível com auditoria. Preservar as duas migrações, RLS, contatos e auditoria. Para retomar após revisão, repetir a transação de pausa com ativo=true e conferir os componentes antes de liberar a interface. O ensaio cobre reversão lógica, sem remoção de estruturas.

Contato privado por pedido (até 2048 bytes), chave de retomada derivada e auditoria separada. Sem acesso direto anon/authenticated às cinco tabelas. A recuperação não retorna contato. A validade de 60 minutos não elimina o registro. Preservar os registros sem limpeza automática e restringir o acesso às cópias no PDV e backups. Não remover contatos com vínculo ou pedido em andamento. Verificar em homologação o acesso ao estado sincronizado após a venda, a exclusão do schema interno da API, a ausência de corpos e tokens nos logs e a revogação de sessões. Não houve homologação hospedada.

Reproduzir tests/checkout-implantacao.test.cjs e tests/checkout-postgres.test.cjs em cluster novo isolado de loopback com pg e @supabase/supabase-js 2.120.0, usuário teste, REI_PG_DESCARTAVEL=1 e base Git disponível. Executar em série. A sessão usa SDK real e adaptadores locais de Auth e PostgREST com JWT fictício e função SQL de sessão. Não valida GoTrue, gateway ou políticas efetivas do ambiente hospedado.
