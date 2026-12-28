# Writing rules

All text in this project obeys ASD-STE100 Simplified Technical English (STE). The [STE website](https://www.asd-ste100.org/) gives the full specification at no cost.

The rule applies to:

- Documents, code comments and commit messages
- Error messages, command output, and the descriptions of tools and fields
- Issues, pull requests and release notes

## The most important rules

1. Write a maximum of 20 words in an instruction. Write a maximum of 25 words in a description.
2. Give one instruction in each sentence. Start with the verb: "Run the check."
3. Write one topic in each paragraph, with a maximum of six sentences.
4. Use the active voice. Write "Crumb keeps the entry", not "the entry is kept".
5. Use simple tenses: present, past and future.
6. Give the condition first: "If the check fails, read the message."
7. Use one word for one meaning. Do not use a different word for the same thing.
8. Do not use contractions or semicolons.
9. Do not make a noun group of more than three words.
10. Use a list for more than two steps or conditions.

## Words

Use only approved words, technical names and technical verbs. This table shows frequent mistakes.

| Do not write       | Write                   |
| ------------------ | ----------------------- |
| `should`           | must, or can            |
| `may`, `might`     | can                     |
| `ensure`, `verify` | make sure               |
| `need`             | must have, or necessary |
| `via`              | through, or with        |
| `however`          | but                     |
| `perform`          | do                      |
| `allow`            | let, or permit          |
| `wrong`            | incorrect               |
| `e.g.`, `i.e.`     | for example, that is    |

## Technical names of this project

Technical names: catalog, client, food day, food key, goal, katori, log, menu item, nutrient, own food, portion, recipe, saved meal, token.

Technical verbs: build, commit, copy, export, import, log, push, restore, run, scale, search.

## The automatic check

`npm run check:text` finds long sentences, contractions, semicolons and the words in the table. It reads Markdown files, comments and the text in the code. It does not examine inline code or text in quotation marks.

The check cannot find all mistakes. For example, it does not find the passive voice. Read your text again before you commit it.
