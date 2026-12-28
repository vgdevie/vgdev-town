# Blender и пропсы

Читать при работе с Blender, пропсами, участками и машинами участков.

## Blender для пайплайна зданий

Установите Blender 4.x или 5.x. В Windows PowerShell задайте путь к
установленному `blender.exe` для текущего терминала:

```powershell
$env:BLENDER_PATH = 'C:\Program Files\Blender Foundation\Blender 5.3\blender.exe'
pnpm blender doctor
pnpm blender check 'C:\path\to\building_ref'
```

Без `BLENDER_PATH` CLI ищет `blender` в `PATH`. Открывайте чужие `.blend`
только через `pnpm blender`: CLI отключает автозапуск скриптов.
Тесты с реальным Blender включаются через `BLENDER_PATH` (`pnpm test:blender`).

## Дальнее представление

Новые здания, пропсы и машины участков добавляются только с готовым дальним
представлением для общих батчей (силуэт в атласе, LOD1 ≤ 2 материалов, thin
instances); на дальнем зуме число вызовов отрисовки не растёт с числом
объектов. Правила и проверка записью «● Запись» —
[50-perf-budgets](../specs/50-quality/50-perf-budgets.md#дальний-зум).

## Каталог пропсов и промпт

Таблица пропсов в автономном промпте
[blender-building-and-lot-prompt](blender-building-and-lot-prompt.md)
генерируется из `assets/props/catalog.mts` между маркерами `PROP_CATALOG`.
После добавления, удаления или изменения пропсов выполнить `pnpm prompt-props`
(руками таблицу не править; актуальность проверяет `check:fast`) и при
необходимости обновить остальной текст промпта о пропсах.
