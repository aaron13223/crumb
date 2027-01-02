# Crumb

Crumb is a self-hosted food log for one user. You can find foods, log food and water, and keep recipes, saved meals and goals. You can also see averages and goal results for a period. Crumb has a REST API and an MCP server. It has no user interface and no AI model.

An AI agent or an app is the client. The client reads the message of the user, and Crumb finds the food and calculates the nutrients.

## Features

- **One food search.** One search finds foods in the catalog, your own foods, recipes, saved meals and restaurant menus.
- **Your past foods.** The search also shows matching foods of your log, with a different spelling and without a food key.
- **Sure or not sure.** Crumb tells the client if a match is sure. If a match is not sure, Crumb writes nothing and gives the candidates.
- **No false zeros.** A value that is not known stays `null`. A day total shows which values are missing.
- **Recipes.** A recipe can have ingredient groups, links and images. A script can import recipes, and a second import adds nothing.
- **Your corrections.** An own food can replace a catalog food with incorrect values.
- **Stated kcal.** If you know only the kcal of a food, Crumb calculates the amount and all other nutrients.
- **Household units.** Crumb knows units such as katori, cup, piece and tablespoon.
- **Safe repeats.** A client can send the same call again with a `repeat_key`, also days later. Crumb does the work only one time.
- **Safe changes.** Entries and saved items have versions. If a call sends the version, it cannot remove a newer change. You can go back to an old version of an entry, or copy it.
- **History that does not change.** A log entry is a copy. A new catalog or a changed recipe does not change an old day.
- **Two interfaces, one core.** The REST API and the 18 MCP tools use the same code. Only the REST API can upload images and add many old entries in one call.
- **Your day.** You set the meal times and the start of the food day. A snack at 01:30 can be part of the day before.
- **Metrics.** Crumb gives averages, goal results and the largest food sources of a nutrient. It does not count today or an incomplete day.
- **Images.** Recipes, foods, meals and entries can have images. Crumb removes the location and all other metadata.

## Requirements

- Node.js 26, or Docker
- A food database. Crumb reads the USDA databases, which are free, some [other databases](docs/food-sources.md), and the [food file](docs/food-sources.md#food-file) of any database.

## Quick start

1. Get the code and install the packages.

   ```sh
   git clone https://github.com/aaron13223/crumb.git
   cd crumb
   npm ci
   ```

2. Download the CSV files of "SR Legacy" and "Foundation Foods" from [USDA FoodData Central](https://fdc.nal.usda.gov/download-datasets). Extract them into `var/sources/usda-sr` and `var/sources/usda-foundation`.

3. Write the list of your food sources in `var/sources.yaml`.

   ```yaml
   sources:
     - type: usda
       sr_legacy: sources/usda-sr
       foundation: sources/usda-foundation
   ```

   Then build the food catalog.

   ```sh
   npm run catalog:build
   ```

4. Make a token. Crumb shows the token only one time.

   ```sh
   npm run token -- create my-client write
   ```

5. Start the server.

   ```sh
   npm start
   ```

6. Search for a food in a second terminal.

   ```sh
   curl -H "Authorization: Bearer <token>" \
     "http://127.0.0.1:8484/api/foods/search?query=banana"
   ```

To connect an MCP client, use the URL `http://127.0.0.1:8484/mcp` and the same `Authorization` header.

If the client is an AI agent, also give it the [starter skill](skills/food-log/SKILL.md). It tells the agent how to divide a message into foods and how to select the correct match.

## Documentation

| Document                                  | Contents                                             |
| ----------------------------------------- | ---------------------------------------------------- |
| [Configuration](docs/configuration.md)    | Settings, files and commands                         |
| [API and MCP](docs/api.md)                | Routes, tools, tokens and errors                     |
| [Starter skill](skills/food-log/SKILL.md) | Instructions for an AI agent that logs food          |
| [Data rules](docs/data-rules.md)          | Food days, goals, averages and unknown values        |
| [Search](docs/search.md)                  | How Crumb finds a food and when a match is sure      |
| [Food sources](docs/food-sources.md)      | The catalog, its sources and the menu files          |
| [Import and export](docs/transfer.md)     | Old food entries, learned names and the export files |
| [Architecture](docs/architecture.md)      | The parts of the code and the databases              |
| [Deployment](deploy/README.md)            | Docker, backup and restore                           |
| [Writing rules](docs/writing.md)          | ASD-STE100 for all text in this project              |
| [Contributing](CONTRIBUTING.md)           | How to change the code                               |
| [Changelog](CHANGELOG.md)                 | The changes in each version                          |

## Security

Crumb has no TLS and is for one user. By default, only the same computer can connect to it. Read [SECURITY.md](SECURITY.md) before you connect Crumb to a network.

## License

[MIT](LICENSE). The food databases are not part of this project and have their own licenses.
