package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
)

func main() {
	real := os.Getenv("ASB_REAL_DOCKER")
	if real == "" {
		fmt.Fprintln(os.Stderr, "ASB_REAL_DOCKER missing")
		os.Exit(2)
	}
	args := os.Args[1:]
	if len(args) > 0 && (args[0] == "run" || args[0] == "create") {
		flags := strings.Split(os.Getenv("ASB_KIND_BUDGET_FLAGS"), "\n")
		if len(flags) < 4 {
			fmt.Fprintln(os.Stderr, "missing resource budget")
			os.Exit(2)
		}
		args = append([]string{args[0]}, append(flags, args[1:]...)...)
	}
	c := exec.Command(real, args...)
	c.Stdin = os.Stdin
	c.Stdout = os.Stdout
	c.Stderr = os.Stderr
	if e := c.Run(); e != nil {
		if x, ok := e.(*exec.ExitError); ok {
			os.Exit(x.ExitCode())
		}
		fmt.Fprintln(os.Stderr, e)
		os.Exit(1)
	}
}
