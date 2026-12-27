# Meu Ano

Aplicativo de calendário e gerenciamento de tarefas, executado no navegador.
Oferece visão mensal e anual, tarefas em várias datas, lembretes e modo escuro.
Os selinhos são calculados a partir das tarefas concluídas e das atividades
mais frequentes, sem publicar a lista de tarefas no repositório.

Em **Planos**, informe datas, disponibilidade, duração das sessões e etapas.
O aplicativo preenche os horários disponíveis e distribui as etapas em ordem,
com até 1.000 sessões por plano. Cada sessão é uma tarefa do calendário e pode
ser editada individualmente. A reorganização mostra uma prévia e preserva as
atividades concluídas. O tempo efetivamente estudado é informado pelo usuário.

As tarefas podem ser classificadas em seis áreas para desbloquear selinhos;
a sugestão automática pode ser alterada ao criar ou editar uma tarefa. Em
**Recompensas**, o saldo é ajustável. Marcar uma ocorrência como não cumprida
emite um alerta, quando ativado, e desconta no máximo uma unidade por ocorrência.
Reabrir uma tarefa não apaga seu histórico nem devolve automaticamente o saldo.

O site pode ser hospedado gratuitamente no GitHub Pages. As tarefas são
armazenadas no navegador e sincronizadas com a Google Agenda da conta
conectada enquanto o aplicativo está aberto. O repositório contém apenas
o código do aplicativo: tarefas, senhas e identificadores do usuário não
fazem parte destes arquivos.

Para conectar a Google Agenda, crie um cliente OAuth de aplicativo da Web no
Google Cloud, ative a Google Calendar API e autorize a origem HTTPS do site.
O cliente é informado no próprio aplicativo, em cada navegador. Use a mesma
conta Google nos aparelhos para sincronizar as tarefas.
Planos e registros de recompensas são sincronizados por eventos privados de
apoio, sem lembretes, na data de 1º de janeiro de 1970 da agenda principal.
As configurações de volume e silêncio ficam no navegador de cada aparelho.
Enquanto o acesso temporário do Google estiver válido, atualizar a mesma aba
mantém a sessão. Depois que ele expirar, a reconexão pode ser feita pelo botão
da Google Agenda; uma nova autorização pode ser solicitada pelo Google.

Os lembretes já enviados à Google Agenda podem ser exibidos no Android mesmo
com o computador desligado. Alterações feitas offline permanecem no navegador
até a próxima conexão.
O menu do aplicativo permite baixar cópias de segurança de tarefas, planos e
recompensas e restaurar também cópias antigas apenas de tarefas.
