document.addEventListener("DOMContentLoaded", () => {
    
    // 1. Set the base exchange rates (How much 1 foreign unit costs in JMD)
    // Based on your screenshot's "SELL ONLINE" column
    const ratesInJMD = {
        JMD: 1,
        USD: 159.15,
        GBP: 211.68,
        CAD: 113.31,
        EUR: 178.18,
        BBD: 82.87,
        KYD: 189.09,
        JPY: 1.0434,
        CHF: 197.49,
        TTD: 26.78
    };

    // Names for display in the table
    const currencyNames = {
        USD: "USD · US dollar",
        GBP: "GBP · British pound",
        CAD: "CAD · Canadian dollar",
        EUR: "EUR · Euro",
        BBD: "BBD · Barbados dollar",
        KYD: "KYD · Cayman dollar",
        JPY: "JPY · Japanese yen",
        CHF: "CHF · Swiss franc",
        TTD: "TTD · Trinidadian dollar"
    };

    // Currency symbols
    const symbols = {
        JMD: "J$",
        USD: "US$",
        GBP: "£",
        CAD: "CA$",
        EUR: "€",
        BBD: "Bds$",
        KYD: "CI$",
        JPY: "¥",
        CHF: "CHF ",
        TTD: "TT$"
    };

    // Get HTML elements for the converter
    const amountInput = document.getElementById('convert-amount');
    const fromSelect = document.getElementById('currency-from');
    const toSelect = document.getElementById('currency-to');
    const convertBtn = document.getElementById('convert-btn');

    const resultFromAmount = document.getElementById('result-from-amount');
    const resultToAmount = document.getElementById('result-to-amount');
    const rateLine1 = document.getElementById('rate-line-1');
    const rateLine2 = document.getElementById('rate-line-2');

    // Function 1: The main converter logic
    const amountError = document.getElementById('convert-error');

    function performConversion() {
        let amount = parseFloat(amountInput.value);
        // No negative (or missing) amounts: show a message and keep the last good result
        if (!Number.isFinite(amount) || amount < 0) {
            amountInput.classList.add('invalid');
            if (amountError) amountError.hidden = false;
            return;
        }
        amountInput.classList.remove('invalid');
        if (amountError) amountError.hidden = true;
        const fromCurr = fromSelect.value;
        const toCurr = toSelect.value;

        const amountInJMD = amount * ratesInJMD[fromCurr];
        const convertedAmount = amountInJMD / ratesInJMD[toCurr];

        const formattedFrom = `${symbols[fromCurr]}${amount.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
        const formattedTo = `${symbols[toCurr]}${convertedAmount.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;

        resultFromAmount.textContent = formattedFrom;
        resultToAmount.textContent = formattedTo;

        const unitRate = ratesInJMD[fromCurr] / ratesInJMD[toCurr];
        const reverseRate = ratesInJMD[toCurr] / ratesInJMD[fromCurr];
        
        rateLine1.innerHTML = `<strong>1 ${fromCurr} = ${unitRate.toFixed(4)} ${toCurr}</strong>`;
        rateLine2.textContent = `1 ${toCurr} = ${reverseRate.toFixed(4)} ${fromCurr}`;
    }

    // Function 2: Generate the Quick Reference Table
    function generateReferenceTable() {
        const tableBody = document.getElementById('reference-table-body');
        if (!tableBody) return; // Stop if we aren't on the converter page

        const baseAmountJMD = 10000;
        
        // We only want to show USD, CAD, and GBP in the quick reference
        const displayCurrencies = ['USD', 'CAD', 'GBP'];

        let rowsHTML = '';

        displayCurrencies.forEach(curr => {
            const rate = ratesInJMD[curr];
            const youGet = baseAmountJMD / rate;

            // Format the numbers
            const formattedRate = rate.toFixed(2);
            const formattedGet = `${symbols[curr]}${youGet.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;

            rowsHTML += `
                <tr>
                    <td><strong>${currencyNames[curr]}</strong></td>
                    <td>1 ${curr} = <br>J$${formattedRate}</td>
                    <td><strong>${formattedGet}</strong></td>
                </tr>
            `;
        });

        tableBody.innerHTML = rowsHTML;
    }

    // Event Listeners for Converter
    if (convertBtn) {
        convertBtn.addEventListener('click', performConversion);
        amountInput.addEventListener('input', performConversion);
        // Block typing a minus sign
        amountInput.addEventListener('keydown', e => { if (e.key === '-' || e.key === 'e') e.preventDefault(); });
        fromSelect.addEventListener('change', performConversion);
        toSelect.addEventListener('change', performConversion);
        
        // Run both functions on page load
        performConversion();
        generateReferenceTable();
    }
});