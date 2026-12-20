# Meu Ano

Aplicativo de calendário e gerenciamento de tarefas, executado no navegador.
Oferece visão mensal e anual, tarefas em várias datas, lembretes e modo escuro.
Os selinhos são calculados a partir das tarefas concluídas e das atividades
mais frequentes, sem publicar a lista de tarefas no repositório.

O site pode ser hospedado gratuitamente no GitHub Pages. As tarefas são
armazenadas no navegador e sincronizadas com a Google Agenda da conta
conectada enquanto o aplicativo está aberto. O repositório contém apenas
o código do aplicativo: tarefas, senhas e identificadores do usuário não
fazem parte destes arquivos.

Para conectar a Google Agenda, crie um cliente OAuth de aplicativo da Web no
Google Cloud, ative a Google Calendar API e autorize a origem HTTPS do site.
O cliente é informado no próprio aplicativo, em cada navegador. Use a mesma
conta Google nos aparelhos para sincronizar as tarefas.
Enquanto o acesso temporário do Google estiver válido, atualizar a mesma aba
mantém a sessão. Depois que ele expirar, a reconexão pode ser feita pelo botão
da Google Agenda; uma nova autorização pode ser solicitada pelo Google.

Os lembretes já enviados à Google Agenda podem ser exibidos no Android mesmo
com o computador desligado. Alterações feitas offline permanecem no navegador
até a próxima conexão.
