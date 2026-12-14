TECTONIC ?= /Users/bytedance/.cache/codex-runtimes/codex-primary-runtime/dependencies/bin/override/tectonic

.PHONY: all clean

all: main.pdf

main.pdf: main.tex references.bib $(wildcard sections/*.tex) $(wildcard figures/*.tex)
	$(TECTONIC) -X compile main.tex

clean:
	rm -f main.pdf main.aux main.bbl main.blg main.log main.out
