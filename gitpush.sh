#!/bin/bash

echo "🔄 Starting current code backup to GitHub..."
echo "------------------------------------------------"

# Ensure safe directory for root/other users
git config --global --add safe.directory /home/fefei/ERP_System 2>/dev/null

cd /home/fefei/ERP_System || { echo "❌ Project folder not found!"; exit 1; }

# Run only on main
if [ "$(git branch --show-current)" != "main" ]; then
    echo "❌ Not on main branch!"
    exit 1
fi

git add . || { echo "❌ Git add failed!"; exit 1; }

# Commit only if there are changes
if git diff --cached --quiet; then
    commitMessage="No new changes"
    echo "ℹ️ Nothing new to commit."
else
    read -p "📝 Enter your commit message (or press Enter for default): " userComment
    commitMessage="${userComment:-Auto Code Backup} : $(date +'%d-%m-%Y %I:%M %p')"
    git commit -m "$commitMessage" || { echo "❌ Commit failed!"; exit 1; }
fi

echo "🚀 Uploading data to GitHub..."
if git push origin main; then
    echo "------------------------------------------------"
    echo "✅ '$commitMessage' - Update is Complete!"
else
    echo "------------------------------------------------"
    echo "❌ Git Push Failed! Please check your connection or GitHub credentials."
    exit 1
fi