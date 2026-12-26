# 生成 client.js 必须先于任何读取该文件的测试或比对。
.PHONY: verify check-fast tests migration
verify: check-fast tests migration

check-fast:
	npm run check

tests:
	npm test

migration:
	python3 -B test/test_migrate_profile.py
