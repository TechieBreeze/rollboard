# Built-in University Emblems (`public/logos/`)

本目录内置了常见中国高校的离线校徽，用于在滚榜榜单与全屏播报舞台优先显示队伍所属学校校徽；若未匹配或图片加载失败，前端自动无缝降级为原彩色首字圆形徽章。

## 自定义扩展（最高优先级）

将任意学校或中学的校徽图片（支持 `.svg` / `.png` / `.webp` / `.jpg`）放入运行目录 `data/logos/`，以学校中文全称或简称命名（如 `华东理工大学.png`、`ECUST.svg`、`某中学.png`），刷新大屏即可生效，无需改代码或重新构建。

## 开源素材来源

- SVG 矢量校徽：`soulteary/china-university-icon`（CC0-1.0 Public Domain）
- 补充高校 PNG 校徽：`xcpcio/The-Information-Of-Universitys-In-China`（MIT License）
