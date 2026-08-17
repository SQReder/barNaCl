[Главная](../../README.ru.md) > [Быстрый старт](../quickstart.ru.md) > Дополнительные инструменты

🇬🇧 [English version](optional-tools.md)

# Дополнительные инструменты

Эти интеграции **не обязательны**. Скиллы работают без них — результаты выводятся в терминал и локальные файлы.

## Docmost

[Docmost](https://docmost.com/) — self-hosted wiki. NaCl может публиковать результаты анализа в страницы Docmost.

**MCP-сервер** (с поддержкой комментариев):
```bash
git clone https://github.com/ITSalt/docmost-mcp.git
cd docmost-mcp && npm install && npm run build
```

**CLI-инструмент** (токен-эффективная публикация):
```bash
cd ~/NaCl/docmost-sync && npm install && npm run build
```

## GitHub Projects

Трекинг задач использует GitHub Issues + Projects v2 через CLI `gh`. Установку
и авторизацию `gh` см. в руководстве по установке для вашей платформы
(например, [Установка на Linux](install-linux.ru.md)).

**Настройка**: запустите `/nacl-init` в проекте — он использует `gh`, чтобы
создать или выбрать доску GitHub Projects, и записывает полученные id в
`config.yaml -> github`. MCP-сервер и API-ключ не нужны.

## Без дополнительных инструментов

- Данные графа остаются в Neo4j. Экспорт в Markdown через `/nacl-render`
- Задачи управляются через файлы `.tl/tasks/` и git
- Все скиллы анализа и разработки работают нормально
