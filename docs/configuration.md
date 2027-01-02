# Configuration

Crumb reads its settings from environment variables. Each setting has a default value.

| Variable              | Default        | Function                                                                   |
| --------------------- | -------------- | -------------------------------------------------------------------------- |
| `CRUMB_DATA_DIR`      | `./var`        | The folder for all data                                                    |
| `HOST`                | `127.0.0.1`    | The address where the server listens                                       |
| `PORT`                | `8484`         | The port of the server                                                     |
| `CRUMB_ALLOWED_HOSTS` | (empty)        | More permitted host names, with commas between them. Localhost is included |
| `CRUMB_TIMEZONE`      | `Asia/Kolkata` | The IANA time zone for the food day                                        |
| `CRUMB_GLASS_ML`      | `250`          | The size of one glass of water, in ml                                      |
| `CRUMB_BOTTLE_ML`     | `1000`         | The size of one bottle of water, in ml                                     |
| `CRUMB_HEALTH_URL`    | local server   | The URL that the restore command uses to find a server that runs           |

For Docker, copy `.env.example` to `deploy/.env` and change the values. Compose does not read a `.env` file in the project folder. In `deploy/.env`, `CRUMB_DATA_DIR` is the data folder on the host. The Compose file sets `HOST` and the data folder in the container.

## Files in the data folder

| File             | Contents                                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------- |
| `main.db`        | The log, own foods, recipes, saved meals, goals, day status, learned names and token hashes |
| `restaurants.db` | Restaurants and their menus                                                                 |
| `sources.yaml`   | The list of your [food sources](food-sources.md#the-source-list)                            |
| `sources/`       | The food databases that the list names. The backup does not include them                    |
| `food_keys.json` | The old and present keys of the USDA foods. Do not delete it                                |
| `catalog/`       | The food catalog. You can delete it and build it again                                      |
| `images/`        | The images, without their metadata                                                          |
| `backups/`       | The backups                                                                                 |

## Commands

Run these commands in the project folder.

| Command                                                 | Function                                  |
| ------------------------------------------------------- | ----------------------------------------- |
| `npm start`                                             | Start the server                          |
| `npm run token -- create <name> <read or write>`        | Make a token                              |
| `npm run token -- list`                                 | Show the tokens, without their values     |
| `npm run token -- revoke <id>`                          | Stop a token                              |
| `npm run catalog:build`                                 | Build the [food catalog](food-sources.md) |
| `npm run menu:import -- <file>`                         | Import a restaurant menu                  |
| `npm run recipes:check`                                 | List lines with grams that do not fit     |
| `node src/transfer/transfer_command.ts history <csv>`   | Import old food entries                   |
| `node src/transfer/transfer_command.ts learned <json>`  | Import learned names                      |
| `node src/transfer/transfer_command.ts export <folder>` | Export all data to CSV and JSON           |

[Import and export](transfer.md) describes the files of the last three commands.

The command `npm run recipes:check` reads recipes and saved meals. It lists each line with grams that do not fit its amount and unit. A difference of 1% or less is rounding. Some weights can be set on purpose, and the command corrects nothing. Use `-- --dir <folder>` for a different data folder.

The files `data/portions.yaml` and `data/synonyms.yaml` contain the household units and the other names of foods. You can change them. Start the server again after a change.
