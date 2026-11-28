# Omarchy Workspace

Questa variante di Omarchy usa Tokyo Night con la sidebar di Herdr. Tiene le chat fissate in alto, le sessioni in esecuzione nella stessa barra e i progetti a cartella. La parte alta della finestra ospita btop e i comandi Token, Lazygit e Domande agenti.

Per aggiornare l'installazione locale, esegui `python3 scripts/install-workspace.py` dalla copia del repository. Il comando richiede Herdr, Node e i mod `lazygit` e `token-usage`. Su macOS i popup btop e Lazygit usano i rispettivi programmi installati con Homebrew. Seleziona il layout `omarchy-workspace` nella palette di Herdr.

I valori sotto le chat provengono dai log Codex o dalla status line di Claude Code. Lo spazio libero indica la finestra di contesto. Le percentuali della quota del piano compaiono nel tooltip mentre la finestra quota è valida. Una sessione senza contatori associabili mostra l'attesa dei dati.

Il launcher di Herdr fornisce a Codex e Claude le istruzioni per aprire le nuove chat indipendenti con `hc run --bg`. La sidebar mostra gli agenti che Herdr Core rileva. I subagenti interni al provider appartengono alla rispettiva sessione.

Il tema e il wallpaper provengono dal repository Omarchy. I mod btop e Domande agenti derivano da [herdr-mods](https://github.com/l1ego/herdr-mods). Le licenze sono nella radice.

## Linear

Installa [Linear Dashboard for Herdr](https://github.com/Morduk95-Debug/herdr-linear) e collega il tuo account. La barra del tema mostra le tre issue assegnate più urgenti e l’ultima menzione da leggere. Ogni voce apre la relativa scheda del pannello.
