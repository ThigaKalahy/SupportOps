# Manager Ops no Chrome

Extensão que mostra os combinados de cada pessoa no Chrome: o número no ícone conta o que venceu
e o que vence hoje, e o clique abre a lista com Feito, Parcial e Não feito em cada combinado, o
"Próximo passo" depois do Feito e "Novo combinado".

- Usa o login do próprio site: quem está logado no Manager Ops no mesmo Chrome já vê os seus
  combinados. A extensão não pede nem guarda senha.
- Mostra o time ativo no site. Para ver outro time, troque de time no Manager Ops.
- O colaborador vê só os próprios combinados; Feito, Parcial e Não feito vão como relato (Parcial
  e Não feito pedem o que impediu), e a daily confirma. Durante a daily, fica só leitura.
- O gestor vê os combinados que estão com ele (os mesmos de "Seus combinados" na home): o Feito
  conclui na hora; Parcial e Não feito vão como relato para a daily.
- Nenhum aviso salta na tela: o lembrete é o número no ícone, atualizado a cada 5 minutos.

## Instalar (piloto, à mão)

1. Copie a pasta `extension` para o computador da pessoa (por exemplo, `C:\ManagerOps\extension`).
   A pasta precisa continuar lá: o Chrome lê a extensão dela.
2. No Chrome, abra `chrome://extensions`.
3. Ligue **Modo do desenvolvedor** (canto superior direito).
4. Clique em **Carregar sem compactação** e escolha a pasta `extension`.
5. Clique no ícone de quebra-cabeça da barra do Chrome e fixe o **Manager Ops**.
6. Entre no Manager Ops nesse mesmo Chrome (se ainda não estiver logado).

O Chrome mostra um aviso sobre extensões no modo do desenvolvedor ao abrir: é esperado nessa forma
de instalação.

## Atualizar

Substitua os arquivos da pasta pela versão nova e clique em **Recarregar** (seta circular) no card
do Manager Ops em `chrome://extensions`.

## Servidor

Por padrão, produção (`https://managerops-omega.vercel.app`). Quem desenvolve pode trocar para
`http://localhost:3000` em **Detalhes → Opções da extensão**.
