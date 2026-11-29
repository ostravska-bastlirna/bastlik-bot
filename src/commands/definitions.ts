import { SlashCommandBuilder, PermissionFlagsBits } from "discord.js";
const base = (name: string, description: string) =>
  new SlashCommandBuilder()
    .setName(name)
    .setDescription(description)
    .setDMPermission(false)
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);
export const commands = [
  base("help", "Nápověda a dostupné příkazy"),
  base("status", "Stav aplikace a modelu"),
  base("poll", "Zpracování ankety").addSubcommand((c) =>
    c
      .setName("summary")
      .setDescription("Vytvořit oba návrhy")
      .addStringOption((o) =>
        o
          .setName("url")
          .setDescription("Veřejná HTTPS adresa Anonylist")
          .setRequired(true),
      )
      .addStringOption((o) =>
        o
          .setName("instructions")
          .setDescription("Pokyny a kontext organizátora")
          .setMaxLength(1200),
      )
      .addStringOption((o) =>
        o
          .setName("selected")
          .setDescription(
            "Vybrané odpovědi: ID nebo jednoznačné názvy, oddělené čárkou",
          ),
      ),
  ),
  base("draft", "Správa návrhů")
    .addSubcommand((c) => c.setName("list").setDescription("Seznam návrhů"))
    .addSubcommand((c) =>
      c
        .setName("show")
        .setDescription("Zobrazit oba výstupy")
        .addStringOption((o) =>
          o.setName("id").setDescription("ID návrhu").setRequired(true),
        ),
    )
    .addSubcommand((c) =>
      c
        .setName("edit")
        .setDescription("Nahradit jeden výstup textem nebo Markdown souborem")
        .addStringOption((o) =>
          o.setName("id").setDescription("ID návrhu").setRequired(true),
        )
        .addStringOption((o) =>
          o
            .setName("field")
            .setDescription("Výstup")
            .setRequired(true)
            .addChoices(
              { name: "Discord", value: "discord" },
              { name: "Outline", value: "outline" },
            ),
        )
        .addIntegerOption((o) =>
          o
            .setName("revision")
            .setDescription("Zobrazená revize návrhu")
            .setRequired(true)
            .setMinValue(1),
        )
        .addStringOption((o) =>
          o.setName("text").setDescription("Celý nový text"),
        )
        .addAttachmentOption((o) =>
          o.setName("file").setDescription("Celý UTF-8 Markdown dokument"),
        ),
    )
    .addSubcommand((c) =>
      c
        .setName("regenerate")
        .setDescription("Přegenerovat pouze jeden výstup")
        .addStringOption((o) =>
          o.setName("id").setDescription("ID návrhu").setRequired(true),
        )
        .addStringOption((o) =>
          o
            .setName("field")
            .setDescription("Výstup")
            .setRequired(true)
            .addChoices(
              { name: "Discord", value: "discord" },
              { name: "Outline", value: "outline" },
            ),
        ),
    )
    .addSubcommand((c) =>
      c
        .setName("publish")
        .setDescription("Náhled přesného obsahu a žádost o schválení")
        .addStringOption((o) =>
          o.setName("id").setDescription("ID návrhu").setRequired(true),
        )
        .addChannelOption((o) =>
          o
            .setName("destination")
            .setDescription("Povolený cílový kanál")
            .setRequired(true),
        ),
    )
    .addSubcommand((c) =>
      c
        .setName("reject")
        .setDescription("Odmítnout návrh")
        .addStringOption((o) =>
          o.setName("id").setDescription("ID návrhu").setRequired(true),
        ),
    ),
];
export const helpText =
  "**Bastlírna Bot**\n/help — nápověda\n/status — stav Pi a modelu\n/poll summary url instructions selected — vytvořit návrhy\n/draft list — seznam návrhů\n/draft show id — shrnutí a Markdown soubor\n/draft edit id field revision text/file — nahradit celý výstup\n/draft regenerate id field — přegenerovat jeden výstup\n/draft publish id destination — zkontrolovat obsah a potvrdit tlačítkem\n/draft reject id — odmítnout\n\nV tomto soukromém kanálu můžete také napsat požadavek s adresou ankety. Rozhodnutí uveďte výslovně, například „Vybrali jsme Komodo a CS2.“ Obsah se nikdy nezveřejní automaticky.";
